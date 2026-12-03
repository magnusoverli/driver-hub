import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Deployments } from '../src/deployments.js';
import { DeploymentJournal } from '../src/deployment-journal.js';
import { Nomad } from '../src/nomad.js';
import { createApi } from '../src/http.js';
import { once } from 'node:events';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hub-handoff-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const jobs = new Map(), writes = [], published = [];
  const nodeId = randomUUID(), id = `driverhub-${nodeId}`;
  const a = randomUUID(), b = randomUUID(), source = randomUUID(), replacement = randomUUID();
  const options = {};
  const site = { journal: await DeploymentJournal.open(dir) };
  const nomad = new Nomad('https://nomad.test', null, 'default', async (url, req) => {
    const [, , route, jobId, verb] = url.pathname.split('/');
    const payload = req.body && JSON.parse(req.body);
    if (verb === 'plan') {
      const target = payload.Job, batch = target.Type === 'batch';
      return Response.json({ JobModifyIndex: jobs.get(target.ID)?.JobModifyIndex ?? 0,
        FailedTGAllocs: batch && options.noSpare ? { prepare: { NodesFiltered: 1 } } : {},
        Annotations: { DesiredTGUpdates: { device: { Place: 0, Stop: 0, Migrate: 0, Canary: 0,
          Preemptions: 0, DestructiveUpdate: options.destructiveUnpin ? 1 : 0 } } } });
    }
    if (route === 'jobs') {
      const { Job, JobModifyIndex, EnforceIndex } = payload;
      assert.equal(EnforceIndex, true);
      assert.equal(JobModifyIndex, jobs.get(Job.ID)?.JobModifyIndex ?? 0);
      const revision = JobModifyIndex + 1;
      const job = { ...Job, Version: revision - 1, JobModifyIndex: revision };
      jobs.set(job.ID, job);
      writes.push(job);
      if (options.loseBatchResponse && job.Type === 'batch') throw new Error('lost preparation response');
      if (options.loseStopResponse && job.Meta?.hub_handoff && job.TaskGroups[0].Count === 0) {
        options.loseStopResponse = false;
        throw new Error('lost response after commit');
      }
      return Response.json({ JobModifyIndex: revision, EvalID: 'evaluation' });
    }
    const job = jobs.get(jobId);
    if (verb === 'allocations') {
      if (job.Type === 'batch') return Response.json([{ NodeID: options.warmOnA ? a : b,
        ClientStatus: options.pullFails ? 'failed' : 'complete', TaskStates: { warm: { State: 'dead', Failed: false,
          StartedAt: new Date().toISOString(), Events: [{ Type: 'Terminated', ExitCode: 0 }] } } }]);
      const stopped = Boolean(job.Meta.hub_handoff);
      const old = { ID: source, NodeID: a, JobVersion: 1, DesiredStatus: stopped ? 'stop' : 'run',
        ClientStatus: stopped ? 'complete' : 'running', TaskStates: { driver: stopped ?
          { State: 'dead', FinishedAt: new Date().toISOString() } : { State: 'running' } } };
      if (stopped && options.lost) old.ClientStatus = 'lost';
      const allocations = stopped && options.missing ? [] : [old];
      if (stopped && job.TaskGroups[0].Count === 1) allocations.push({ ID: replacement, NodeID: b,
        JobVersion: job.Version, DesiredStatus: 'run', ClientStatus: 'running', TaskStates: { driver: { State: 'running' } } });
      return Response.json(allocations);
    }
    if (req.method === 'DELETE') {
      assert.equal(job.Type, 'batch');
      jobs.delete(jobId);
      return Response.json({ EvalID: 'removed' });
    }
    return job ? Response.json(job) : new Response(null, { status: 404 });
  });
  const services = { site, nomad, datacenters: ['dc1'], registry: '127.0.0.1:5480',
    store: { load: (driverId, version) => ({ configuration: { inputs: [] }, record: { driverId, version,
      image: { platforms: ['linux/amd64'], digest: `sha256:${version[0].repeat(64)}` } } }), archivePath() {} },
    images: { publish(record) { published.push(record.version); } } };
  const hub = new Deployments(services);
  await hub.stage({ driverId: 'meter', version: '1.0.0' }, false, nodeId);
  await hub.change(nodeId, 'start', { revision: 1 });
  writes.length = published.length = 0;
  const update = preview => hub.change(nodeId, 'update', { revision: 2, version: '2.0.0' }, preview);
  return { hub, options, writes, published, update, a, b, nodeId, jobs, id, async reopen() {
    site.journal = await DeploymentJournal.open(dir);
    const reopened = new Deployments(services);
    await reopened.restoreRecords();
    return reopened;
  } };
}

test('default update warms a different Docker cache before requesting stop, then releases the pin in place', async t => {
  const { update, writes, published, jobs, id, a, b, nodeId, hub } = await fixture(t);
  assert.equal((await update(true)).schedulable, true);
  assert.deepEqual([writes, published], [[], []], 'preview must not publish or register anything');
  const result = await update();
  assert.equal(result.revision, 5);
  const [batch, stopped, active, unpinned] = writes;
  assert.equal(writes.length, 4);
  assert.deepEqual([...jobs.keys()], [id]);
  const group = batch.TaskGroups[0], warm = group.Tasks[0];
  assert.equal(group.Constraints.at(-1).RTarget, a);
  assert.equal(group.Constraints.at(-1).Operand, '!=');
  assert.equal(warm.Config.image, active.TaskGroups[0].Tasks[0].Config.image);
  assert.deepEqual(warm.Config.entrypoint, ['/sbin/docker-init']);
  assert.deepEqual(warm.Config.args, ['--version']);
  assert.ok(warm.Config.init && warm.Config.healthchecks.disable && warm.Config.network_mode === 'none');
  assert.equal(warm.Env, undefined);
  assert.equal(warm.Templates, undefined);
  assert.deepEqual([stopped, active, unpinned].map(j => j.TaskGroups[0].Count), [0, 1, 1]);
  assert.deepEqual([stopped, active].map(j => j.TaskGroups[0].Constraints.at(-1).RTarget), [b, b]);
  assert.equal(unpinned.TaskGroups[0].Constraints.length, active.TaskGroups[0].Constraints.length - 1);
  assert.deepEqual(active.Meta, unpinned.Meta, 'metadata-only changes can restart the replacement');
  assert.deepEqual(active.TaskGroups[0].Tasks, unpinned.TaskGroups[0].Tasks);
  assert.equal(active.TaskGroups[0].Tasks[0].Env.VIDEOIPATH_NODE_ID, nodeId);
  const { device } = hub.record(nodeId);
  assert.ok(device.running && !device.handoff);
  assert.equal(device.previous.version, '1.0.0');
});

for (const [fault, code] of [['noSpare', 'placement_failed'], ['pullFails', 'prewarm_failed'],
  ['loseBatchResponse', 'nomad_write_unconfirmed'], ['warmOnA', 'prewarm_failed']]) {
  test(`${fault} leaves the running job and journal revision untouched`, async t => {
    const { options, update, writes, id, jobs, hub, nodeId } = await fixture(t);
    options[fault] = true;
    if (fault === 'noSpare') assert.equal((await update(true)).schedulable, false);
    await assert.rejects(update(), { code });
    assert.ok(writes.every(j => j.Type === 'batch'));
    assert.deepEqual([...jobs.keys()], [id]);
    assert.equal(hub.record(nodeId).runtimeRevision, 2);
  });
}

for (const fault of ['lost', 'missing']) {
  test(`a ${fault} predecessor cannot authorize activation, including on retry`, async t => {
    const { options, update, hub, nodeId, jobs, id } = await fixture(t);
    options[fault] = true;
    await assert.rejects(update(), { code: 'handoff_exit_unknown' });
    await assert.rejects(hub.change(nodeId, 'start', { revision: 3 }), { code: 'handoff_exit_unknown' });
    await assert.rejects(hub.remove(nodeId, 3), { code: 'handoff_exit_unknown' });
    assert.equal(jobs.get(id).TaskGroups[0].Count, 0);
    options[fault] = false;
    assert.equal((await hub.change(nodeId, 'start', { revision: 3 })).revision, 5);
  });
}

test('restart reconciles a lost stop response and resumes the same prepared handoff', async t => {
  const { options, update, reopen, nodeId, writes } = await fixture(t);
  options.loseStopResponse = true;
  await assert.rejects(update(), { code: 'nomad_write_unconfirmed' });
  const hub = await reopen();
  assert.equal(hub.record(nodeId).runtimeRevision, 5);
  assert.equal(writes.filter(j => j.Type === 'batch').length, 1);
});

test('a destructive unpin plan leaves B running and retries only the constraint edit', async t => {
  const { options, update, reopen, nodeId, jobs, id, writes } = await fixture(t);
  options.destructiveUnpin = true;
  await assert.rejects(update(), { code: 'handoff_pending' });
  assert.equal(jobs.get(id).JobModifyIndex, 4);
  options.destructiveUnpin = false;
  const hub = await reopen();
  assert.equal(hub.record(nodeId).runtimeRevision, 5);
  assert.equal(writes.length, 4);
});

test('allocation watch preserves large indexes and recovers if Nomad restores an older snapshot', async () => {
  let index = '9007199254740993';
  const urls = [];
  const nomad = new Nomad('http://localhost', null, 'default', async url => {
    urls.push(url);
    return Response.json([], { headers: { 'X-Nomad-Index': index } });
  });
  const first = await nomad.watchAllocations('job', null, 10000);
  assert.equal(urls[0].searchParams.has('index'), false);
  index = '3';
  const restored = await nomad.watchAllocations('job', first.index, 10000);
  assert.equal(urls[1].searchParams.get('index'), '9007199254740993');
  assert.equal(urls[1].searchParams.get('wait'), '10000ms');
  assert.equal(restored.index, null);
});

test('a slow prewarm allows unrelated stops while serializing same-device changes and other prewarms',
  { timeout: 5000 }, async t => {
    const slow = randomUUID(), other = randomUUID(), next = randomUUID();
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), calls = [];
    const server = createApi(null, null, { deployments: {
      label() {}, async change(id, action) {
        calls.push(`${id}/${action}`);
        if (id === slow && action === 'update') {
          entered.resolve();
          await release.promise;
        }
        return { nodeId: id, revision: 1 };
      }, async stage() { calls.push('stage'); return { nodeId: randomUUID(), revision: 1 }; }
    } }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const post = async path => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/deployments${path}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"version":"2.0.0","revision":1}' });
      await response.text();
      assert.equal(response.status, 200);
    };
    const first = post(`/${slow}/update`);
    await entered.promise;
    const queued = [post(`/${slow}/stop`), post(`/${next}/update`)];
    try {
      await post(`/${other}/stop`);
      assert.deepEqual(calls, [`${slow}/update`, `${other}/stop`]);
      queued.push(post(''));
    } finally { release.resolve(); }
    await Promise.all([first, ...queued]);
    assert.ok(calls.includes(`${slow}/stop`) && calls.includes(`${next}/update`));
    assert.equal(calls.at(-1), 'stage');
  });
