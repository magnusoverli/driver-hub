import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Deployments } from '../src/deployments.js';
import { DeploymentEvents } from '../src/events.js';
import { createApi, settleEvents } from '../src/http.js';
import { Nomad } from '../src/nomad.js';

const nodeId = '087aa0f0-8ee9-49f0-aa74-127014499fc1';
const jobPath = `/v1/job/driverhub-${nodeId}`;
const operator = { kind: 'operator', name: 'admin' };

// A Nomad that answers from `state`: the job's versions, its allocations, nodes and all Hub allocations.
function stubNomad(state) {
  return new Nomad('http://nomad.invalid', null, 'default', async url => {
    if (url.pathname === `${jobPath}/versions`) {
      if (state.versions === null) return new Response('job not found', { status: 404 });
      return Response.json(state.versions === 'invalid' ? { surprise: true } : { Versions: state.versions });
    }
    if (url.pathname === `${jobPath}/allocations`) return Response.json(state.allocations ?? []);
    if (url.pathname === '/v1/nodes') {
      if (state.nodes === 'denied') return new Response('Permission denied', { status: 403 });
      return Response.json(state.nodes ?? []);
    }
    if (url.pathname === '/v1/allocations') {
      assert.equal(url.searchParams.has('prefix'), false);
      assert.equal(url.searchParams.get('filter'), 'JobID matches "^driverhub-"');
      return Response.json(state.hubAllocations ?? []);
    }
    return new Response('not found', { status: 404 });
  });
}

const version = (Version, JobModifyIndex, count = 1, extra = {}) =>
  ({ Version, JobModifyIndex, TaskGroups: [{ Count: count }], ...extra });
const allocation = (JobVersion, ClientStatus, extra = {}) =>
  ({ ID: `alloc-${JobVersion}-${ClientStatus}`, JobVersion, ClientStatus, DesiredStatus: 'run', NodeName: 'client-2', ...extra });

async function eventStore(t) {
  const root = await mkdtemp(join(tmpdir(), 'driverhub-verify-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, events: await DeploymentEvents.open(join(root, 'events')) };
}

test('a change is applied once its job version runs, and failed when its allocation fails', async () => {
  const state = { versions: [version(3, 120), version(2, 110)], allocations: [allocation(2, 'complete'), allocation(3, 'pending')] };
  const deployments = new Deployments({ nomad: stubNomad(state) });
  assert.equal(await deployments.verify({ nodeId, revision: 120 }), null, 'still starting: no answer yet');

  state.allocations = [allocation(3, 'running')];
  assert.deepEqual(await deployments.verify({ nodeId, revision: 120 }), { state: 'applied', detail: 'client-2' });

  state.allocations = [allocation(3, 'failed', { TaskStates: { driver: { Events: [
    { Type: 'Received', Time: 1 }, { Type: 'Driver Failure', DisplayMessage: 'no such image', FailsTask: true, Time: 2 }
  ] } } })];
  assert.deepEqual(await deployments.verify({ nodeId, revision: 120 }), { state: 'failed', detail: 'Driver Failure' });
});

test('a stop is applied when nothing it replaced still runs, and a replaced change is superseded', async () => {
  const state = { versions: [version(4, 130, 0), version(3, 120)], allocations: [allocation(3, 'running')] };
  const deployments = new Deployments({ nomad: stubNomad(state) });
  assert.equal(await deployments.verify({ nodeId, revision: 130 }), null, 'the old allocation is still stopping');
  state.allocations = [allocation(3, 'complete')];
  assert.deepEqual(await deployments.verify({ nodeId, revision: 130 }), { state: 'applied' });

  // The start at 120 never ran before the stop at 130 replaced it.
  state.allocations = [allocation(3, 'pending')];
  assert.deepEqual(await deployments.verify({ nodeId, revision: 120 }), { state: 'superseded' });
  // A start that ran before the stop replaced it still took effect.
  state.allocations = [allocation(3, 'complete', { DesiredStatus: 'stop',
    TaskStates: { driver: { State: 'dead', StartedAt: '2026-11-29T08:00:00Z' } } })];
  assert.deepEqual(await deployments.verify({ nodeId, revision: 120 }), { state: 'applied', detail: 'client-2' });
  // Nomad no longer keeps the version, but a newer one exists.
  assert.deepEqual(await deployments.verify({ nodeId, revision: 90 }), { state: 'superseded' });
  // A job stopped with `nomad job stop` keeps Count=1 but runs nothing.
  state.versions = [version(5, 140, 1, { Stop: true })];
  state.allocations = [];
  assert.deepEqual(await deployments.verify({ nodeId, revision: 140 }), { state: 'applied' });
});

test('a prepared update with declared checks needs fresh communication on the replacement', async () => {
  const candidate = version(4, 130, 1, { Meta: { hub_handoff: 'prepared' } });
  candidate.TaskGroups[0].Tasks = [{ Services: [{ Checks: [{ Name: 'driver-communication' }, { Name: 'device-connection' }] }] }];
  const state = { versions: [candidate], allocations: [allocation(4, 'running')] };
  const nomad = stubNomad(state);
  const Timestamp = Math.floor(Date.now() / 1000);
  const observations = { control: { Task: 'driver', Check: 'driver-communication', Timestamp, Status: 'success' } };
  nomad.checks = async () => observations;
  const verify = () => new Deployments({ nomad }).verify({ action: 'update', nodeId, revision: 130 });
  assert.equal(await verify(), null);
  observations.device = { Task: 'driver', Check: 'device-connection', Timestamp, Status: 'success', StatusCode: 200 };
  assert.equal((await verify()).state, 'applied');
  observations.control.Timestamp -= 31;
  assert.equal(await verify(), null);
});

test('a purged job supersedes the change, and an unexpected answer leaves it open', async () => {
  const state = { versions: null };
  const deployments = new Deployments({ nomad: stubNomad(state) });
  assert.deepEqual(await deployments.verify({ nodeId, revision: 120 }), { state: 'superseded', detail: 'job_missing' });
  state.versions = 'invalid';
  assert.equal(await deployments.verify({ nodeId, revision: 120 }), null);
  state.versions = [version(1, 100)];
  assert.equal(await deployments.verify({ nodeId, revision: 120 }), null, 'a revision Nomad has not reported yet');
});

test('an HA rollout requires one communicating owner and all requested standbys ready', async () => {
  const candidate = version(2, 100, 2, { Meta: { standby: 'nomad-lock-v1' } });
  candidate.TaskGroups[0].Tasks = [{ Services: [{ Checks: [{ Name: 'driver-communication' }, { Name: 'standby-ready' }] }] }];
  const state = { versions: [candidate], allocations: ['a', 'b'].map(ID => allocation(2, 'running', { ID })) };
  const nomad = stubNomad(state);
  const control = { a: 'success', b: 'failure' }, standby = { a: 'failure', b: 'success' };
  const stamp = Math.floor(Date.now() / 1000);
  let ownerStandbyStamp = stamp;
  nomad.checks = async id => Object.fromEntries([['driver-communication', control[id]], ['standby-ready', standby[id]]]
    .map(([Check, Status]) => [Check, { Check, Status, Task: 'driver',
      Timestamp: id === 'a' && Check === 'standby-ready' ? ownerStandbyStamp : stamp - 1 }]));
  const verify = () => new Deployments({ nomad }).verify({ action: 'start', nodeId, revision: 100 });
  assert.equal((await verify()).state, 'applied');
  state.allocations.push(allocation(1, 'lost', { DesiredStatus: 'stop' }));
  assert.equal((await verify()).state, 'applied', 'retired losses do not erase current role evidence');
  state.allocations.push(allocation(2, 'running', { ID: 'retiring', DesiredStatus: 'stop' }));
  assert.equal(await verify(), null, 'monitoring a successor does not prove the previous process exited');
  state.allocations.pop();
  standby.a = 'success';
  assert.equal(await verify(), null, 'one allocation reporting both roles cannot confirm an owner');
  standby.a = 'failure';
  ownerStandbyStamp -= 31;
  assert.equal(await verify(), null, 'a stale negative standby check cannot confirm the owner');
  ownerStandbyStamp = stamp;
  control.b = 'success';
  assert.equal(await verify(), null);
  control.b = 'failure';
  standby.b = 'failure';
  assert.equal(await verify(), null);
});

test('accepted changes keep their revision until settled, and settled results survive a restart', async t => {
  const { root, events } = await eventStore(t);
  const started = await events.record({ action: 'start', nodeId, actor: operator, outcome: 'succeeded', revision: 120 });
  await events.record({ action: 'rename', nodeId, actor: operator, outcome: 'succeeded', revision: 121 });
  await events.record({ action: 'stop', nodeId, actor: operator, outcome: 'failed', revision: 122, code: 'revision_conflict' });
  assert.deepEqual(events.unsettled().map(e => e.id), [started.id], 'only accepted runtime changes are verified');

  await events.settle({ [started.id]: { state: 'applied', detail: 'client-2' }, unknown: { state: 'applied' } });
  assert.deepEqual(events.unsettled(), []);
  await events.settle({ [started.id]: { state: 'failed' } });
  const reopened = await DeploymentEvents.open(join(root, 'events'));
  const result = reopened.list().find(e => e.id === started.id).result;
  assert.equal(result.state, 'applied', 'a settled result is final');
  assert.equal(result.detail, 'client-2');
  assert.ok(Date.parse(result.at));

  const bad = await events.record({ action: 'start', nodeId, actor: operator, outcome: 'succeeded', revision: 130 });
  await events.settle({ [bad.id]: { state: 'applied', detail: '<script>' } });
  assert.equal(events.list().find(e => e.id === bad.id).result, undefined, 'an invalid detail is not saved');
});

test('reading events settles what Nomad can answer for, and gives up on a change after 30 minutes', async t => {
  const { events } = await eventStore(t);
  const state = { versions: [version(2, 120)], allocations: [allocation(2, 'pending')] };
  const deployments = new Deployments({ nomad: stubNomad(state) });
  const event = await events.record({ action: 'update', nodeId, actor: operator, outcome: 'succeeded', revision: 120, version: '2.0.0' });

  const apiTokens = { find: header => header === 'Bearer viewer' ? { name: 'Monitoring', role: 'viewer' } : null };
  const server = createApi(null, null, { deployments, events, apiTokens });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const read = async () => (await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/events`,
    { headers: { Authorization: 'Bearer viewer' } })).json()).events[0].result;

  assert.deepEqual(await read(), { state: 'pending' });
  state.allocations = [allocation(2, 'running')];
  // Reads within a second share one check.
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal((await read()).state, 'applied');

  const late = await events.record({ action: 'start', nodeId, actor: operator, outcome: 'succeeded', revision: 140 });
  state.versions = [version(3, 140), version(2, 120)];
  state.allocations = [allocation(3, 'pending')];
  await settleEvents(events, deployments, Date.parse(late.at) + 60_000);
  assert.equal(events.unsettled().length, 1, 'still starting a minute later');
  await settleEvents(events, deployments, Date.parse(late.at) + 31 * 60_000);
  assert.deepEqual({ ...events.list()[0].result, at: undefined }, { state: 'failed', detail: 'timeout', at: undefined });
  assert.equal(events.list().find(e => e.id === event.id).result.state, 'applied');
});

test('Nomad clients list their state, Hub drivers and image service, and a token without node access says so', async () => {
  const state = {
    nodes: [
      { ID: 'n2', Name: 'client-10', Datacenter: 'dc1', Status: 'ready', SchedulingEligibility: 'eligible', Drain: false, Version: '1.9.3' },
      { ID: 'n1', Name: 'client-2', Datacenter: 'dc-edge', Status: 'down', SchedulingEligibility: 'ineligible', Drain: true, Version: '1.9.3' },
      { ID: 'n3', Name: 'other', Datacenter: 'lab', Status: 'strange', SchedulingEligibility: 'eligible' },
      { Name: 'no id' }
    ],
    hubAllocations: [
      { JobID: `driverhub-${nodeId}`, NodeID: 'n2', ClientStatus: 'running', DesiredStatus: 'run' },
      { JobID: 'driverhub-other', NodeID: 'n2', ClientStatus: 'pending', DesiredStatus: 'run' },
      { JobID: 'driverhub-old', NodeID: 'n2', ClientStatus: 'running', DesiredStatus: 'stop' },
      { JobID: 'driverhub-images', NodeID: 'n2', ClientStatus: 'running', DesiredStatus: 'run' },
      { JobID: 'driverhub-images', NodeID: 'n1', ClientStatus: 'failed', DesiredStatus: 'run', NextAllocation: 'replaced' },
      { JobID: 'driverhub-images', NodeID: 'n1', ClientStatus: 'lost', DesiredStatus: 'run' }
    ]
  };
  const deployments = new Deployments({ nomad: stubNomad(state), datacenters: ['dc*'] });
  const { clients, reason } = await deployments.clients();
  assert.equal(reason, undefined);
  assert.deepEqual(clients.map(c => c.name), ['client-2', 'client-10', 'other'], 'sorted by name, numbers in order');
  assert.deepEqual(clients[1], { id: 'n2', name: 'client-10', datacenter: 'dc1', status: 'ready', eligible: true,
    draining: false, version: '1.9.3', inDatacenters: true, devices: 1, imageService: 'running' });
  assert.equal(clients[0].imageService, 'lost', 'the replaced allocation is ignored');
  assert.equal(clients[0].inDatacenters, true, 'dc* matches dc-edge');
  assert.deepEqual([clients[2].status, clients[2].inDatacenters, clients[2].imageService, clients[2].devices],
    ['unknown', false, null, 0]);

  state.nodes = 'denied';
  assert.deepEqual(await deployments.clients(), { clients: [], reason: 'access_denied' });
});
