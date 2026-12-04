import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Deployments } from '../src/deployments.js';
import { createJob } from '../src/job.js';

const spec = { nodeId: randomUUID(), driverId: 'probe', version: '1.0.0', settings: {} };
const release = { record: { image: { platforms: ['linux/amd64'], digest: `sha256:${'a'.repeat(64)}` } },
  configuration: { schemaVersion: 3, standby: 'nomad-lock-v1', controlHealth: { port: 8080, path: '/control' },
    inputs: [{ name: 'replicas', type: 'integer', env: 'DRIVER_REPLICAS', required: false,
      minimum: 1, maximum: 3, default: 1 }] } };
function job(settings, running) {
  return { ...createJob({ spec: { ...spec, settings }, release, previous: null, running,
    image: 'probe', namespace: 'default', datacenters: ['dc1'] }), Version: 0, JobModifyIndex: 10 };
}

test('changing mode distinguishes a never-started job from missing or partial exit history on update and rollback', async () => {
  let current = job({}, false);
  let versions = [current], allocations = [];
  const nomad = { namespace: 'default', get: async () => structuredClone(current),
    allocations: async () => allocations, versions: async () => ({ Versions: versions }),
    plan: async () => ({ currentRevision: current.JobModifyIndex, schedulable: true }),
    submit: async next => {
      current = { ...next, Version: current.Version + 1, JobModifyIndex: current.JobModifyIndex + 1 };
      versions = [current, ...versions];
      return { revision: current.JobModifyIndex };
    } };
  const hub = new Deployments({ nomad, datacenters: ['dc1'], registry: 'images.test', images: { publish() {} },
    store: { load: async () => release, archivePath: () => '' } });
  const change = (action, preview, input) => hub.change(spec.nodeId, action, { revision: current.JobModifyIndex, ...input }, preview);
  const target = { version: spec.version, settings: { replicas: 2 } };
  assert.equal((await change('update', true, target)).requiresExitConfirmation, undefined);
  await change('update', false, target);
  assert.equal((await change('rollback', true)).requiresExitConfirmation, undefined);
  await change('start', false);
  await assert.rejects(change('rollback', false, { replicasStopped: true }), { code: 'standby_transition' });
  await change('stop', false);
  assert.equal((await change('rollback', true)).requiresExitConfirmation, true);
  await assert.rejects(change('rollback', false), { code: 'standby_exit_unconfirmed' });
  versions = [current]; // GC: no running version or allocation remains visible.
  await assert.rejects(change('rollback', false), { code: 'standby_exit_unconfirmed' });
  allocations = [{ DesiredStatus: 'stop', ClientStatus: 'running' }];
  await assert.rejects(change('rollback', false, { replicasStopped: true }), { code: 'standby_transition' });
  allocations = [{ DesiredStatus: 'stop', ClientStatus: 'lost' }];
  await change('rollback', false, { replicasStopped: true });
  assert.equal(current.TaskGroups[0].Count, 0);
  assert.equal(current.Meta.standby, undefined);
});

test('updating a coordinated deployment to another protocol requires stop and confirmed exit', async () => {
  const current = job({ replicas: 3 }, true);
  const nextRelease = { ...release, configuration: { ...release.configuration, standby: 'nomad-cas-v2' } };
  const nomad = { namespace: 'default', get: async () => current, allocations: async () => [{ ClientStatus: 'complete' }],
    plan: async next => {
      assert.equal(next.Meta.standby, 'nomad-cas-v2');
      assert.equal(next.TaskGroups[0].Update.HealthCheck, 'manual');
      return { currentRevision: current.JobModifyIndex, schedulable: true };
    } };
  const hub = new Deployments({ nomad, datacenters: ['dc1'], registry: 'images.test',
    store: { load: async () => nextRelease }, images: {} });
  const update = preview => hub.change(spec.nodeId, 'update',
    { revision: current.JobModifyIndex, version: '1.1.0', settings: { replicas: 3 } }, preview);
  await assert.rejects(update(true), { code: 'standby_transition' });
  current.TaskGroups[0].Count = 0;
  assert.equal((await update(true)).requiresExitConfirmation, true);
  await assert.rejects(update(false), { code: 'standby_exit_unconfirmed' });
});

test('manual rollout advances only the current deployment and only allocations with fresh, complementary checks', async () => {
  const current = job({ replicas: 2 }, true);
  const rollout = { ID: randomUUID(), JobID: current.ID, JobVersion: current.Version,
    JobSpecModifyIndex: current.JobModifyIndex, Status: 'running', Namespace: 'default' };
  const allocation = { ID: randomUUID(), JobID: current.ID, JobVersion: current.Version, Namespace: 'default',
    DesiredStatus: 'run', ClientStatus: 'running', TaskStates: { driver: { State: 'running' } } };
  const writes = [];
  const control = { Task: 'driver', Timestamp: Math.floor(Date.now() / 1000), Check: 'driver-communication', Status: 'failure' };
  const standby = { ...control, Check: 'standby-ready', Status: 'failure' };
  const nomad = { address: 'https://nomad.test', namespace: 'default', get: async () => current,
    collection: async path => {
      if (path.startsWith('deployments?')) return [rollout];
      assert.equal(path, `deployment/allocations/${rollout.ID}`);
      return [allocation];
    },
    checks: async () => ({ control, standby }),
    call: async (path, options) => {
      assert.equal(path, `deployment/allocation-health/${rollout.ID}`);
      assert.equal(options.method, 'PUT');
      assert.deepEqual(options.body, { DeploymentID: rollout.ID, HealthyAllocationIDs: [allocation.ID] });
      writes.push(allocation.ID);
    } };
  const advance = () => new Deployments({ nomad }).advanceStandbyRollouts();
  await advance(); // alive, but cannot contend
  standby.Status = control.Status = 'success';
  await advance(); // conflicting probes
  control.Status = 'failure';
  standby.Timestamp -= 31;
  await advance(); // expired
  standby.Timestamp = control.Timestamp;
  rollout.JobSpecModifyIndex++;
  await advance(); // superseded deployment
  assert.equal(writes.length, 0);
  rollout.JobSpecModifyIndex--;
  await advance();
  assert.equal(writes.length, 1, 'a prepared standby unblocks Nomad');
  allocation.DeploymentStatus = { Healthy: true };
  await advance();
  assert.equal(writes.length, 1, 'resume reads Nomad before writing');
  allocation.DeploymentStatus = { Healthy: null };
  standby.Status = 'failure';
  control.Status = 'success';
  await advance();
  assert.equal(writes.length, 2, 'a communicating owner can also unblock Nomad');

  const observation = await new Deployments({ nomad }).observe(current, [allocation,
    { JobVersion: 0, DesiredStatus: 'stop', ClientStatus: 'lost' }]);
  assert.equal(observation.lostAllocations, 1);
  assert.equal(observation.communicationEvidence.allocationId, allocation.ID);
  assert.equal(observation.readyStandbys, 0);
  const second = { ...allocation, ID: randomUUID() };
  const nodes = [allocation, second];
  let ownerId = allocation.ID;
  const passive = { control: { ...control, Status: 'failure' }, standby: { ...standby, Status: 'success' } };
  nomad.checks = async id => id === ownerId ? { control, standby } : passive;
  const hub = new Deployments({ nomad });
  for (const owner of nodes) {
    ownerId = owner.ID;
    const observed = await hub.observe(current, nodes);
    assert.equal(observed.communicationEvidence.allocationId, ownerId);
    assert.deepEqual(observed.standbyAllocationIds, nodes.filter(a => a.ID !== ownerId).map(a => a.ID));
  }
  nomad.checks = async () => ({ control, standby });
  const conflicting = await hub.observe(current, nodes);
  assert.equal(conflicting.communication, 'unknown');
  assert.equal(conflicting.communicationEvidence.reason, 'conflicting_active_reports');
  assert.equal(conflicting.standbyAllocationIds, undefined);
  const retiring = { ...allocation, ID: randomUUID(), DesiredStatus: 'stop', NodeName: 'nomad-3' };
  current.TaskGroups[0].Count = 3;
  nomad.checks = async id => id === retiring.ID ? null : id === second.ID ? { control, standby } : passive;
  const handoff = await hub.observe(current, [...nodes, retiring]);
  assert.equal(handoff.communicationEvidence.allocationId, second.ID);
  assert.equal(handoff.runningReplicas, 2);
  assert.equal(handoff.replicaCount, 3);
  assert.deepEqual(handoff.standbyAllocationIds, [allocation.ID]);
  assert.deepEqual(handoff.retiringAllocations.map(a => a.host), ['nomad-3']);
  nomad.checks = async id => id === allocation.ID ? passive : { control, standby };
  assert.equal((await hub.observe(current, [...nodes, retiring])).communicationEvidence.reason, 'conflicting_active_reports');
});
