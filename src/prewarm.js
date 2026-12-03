import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from './errors.js';
import { uuidPattern } from './request-key.js';

const nodeAttribute = '${node.unique.id}';
const terminal = allocation => ['complete', 'failed'].includes(allocation.ClientStatus);
const pin = target => ({ LTarget: nodeAttribute, Operand: '=', RTarget: target });

export async function updateSource(nomad, job) {
  const active = (await nomad.allocations(job.ID)).filter(a => !terminal(a));
  const [source] = active;
  expect(active.length === 1 && Number.isSafeInteger(job.Version) && source.JobVersion === job.Version &&
    source.DesiredStatus === 'run' && source.ClientStatus === 'running' &&
    source.TaskStates?.driver?.State === 'running' && uuidPattern.test(source.ID) && uuidPattern.test(source.NodeID),
  'Wait for a single confirmed running driver before preparing this update', 409, 'prewarm_source_unknown');
  return source;
}

// A batch allocation lets the scheduler pick a compatible alternate client with room for the
// real task. Docker injects its own tini with init=true, even into a scratch image. Neither the
// image entrypoint, its CMD nor its HEALTHCHECK is allowed to run. No device bindings are copied.
function preparationJob(job, source) {
  const group = job.TaskGroups[0], task = group.Tasks[0];
  const id = `driverhub-prewarm-${randomUUID()}`;
  return {
    ID: id, Name: id, Type: 'batch', Priority: 1, Namespace: job.Namespace, Datacenters: job.Datacenters,
    Meta: { managed_by: 'driver-hub-prewarm', device_job: job.ID },
    TaskGroups: [{
      Name: 'prepare', Count: 1,
      Constraints: [...group.Constraints, { LTarget: nodeAttribute, Operand: '!=', RTarget: source.NodeID }],
      RestartPolicy: { Attempts: 0, Mode: 'fail' }, ReschedulePolicy: { Attempts: 0, Unlimited: false },
      Tasks: [{ Name: 'warm', Driver: 'docker', Resources: task.Resources,
        Config: { image: task.Config.image, force_pull: false, init: true, entrypoint: ['/sbin/docker-init'],
          args: ['--version'], network_mode: 'none', readonly_rootfs: true, cap_drop: ['all'],
          healthchecks: { disable: true } } }]
    }]
  };
}

async function waitForAllocation(nomad, id, inspect, timeout, message) {
  const deadline = Date.now() + timeout;
  let index;
  do {
    const observed = await nomad.watchAllocations(id, index, Math.min(10000, Math.max(1, deadline - Date.now())));
    const result = inspect(observed.allocations);
    if (result) return result;
    // Nomad wakes a blocking read when the allocation changes; no fixed polling delay
    // on the control gap. Back off if a proxy strips the response index.
    if (!observed.index || observed.index === index) await delay(250);
    index = observed.index;
  } while (Date.now() < deadline);
  expect(false, message, 409, 'handoff_timeout');
}

export async function previewPreparation(nomad, job, source) {
  const plan = await nomad.plan(preparationJob(job, source), { noPreemption: true });
  return { placementFailures: plan.placementFailures, schedulable: plan.schedulable };
}

export async function prepareDestination(nomad, job, source) {
  const batch = preparationJob(job, source);
  try {
    await nomad.submit(batch, 0, undefined, { noPreemption: true });
  } catch (error) {
    // The create may have landed even if its reply did not. Only clean up this request's
    // unique, verified helper; do not retry the registration or touch the serving job.
    if (['nomad_write_unconfirmed', 'nomad_unavailable'].includes(error.code)) {
      const found = await nomad.get(batch.ID);
      if (found?.Meta?.managed_by === batch.Meta.managed_by && found.Meta.device_job === job.ID &&
        found.TaskGroups?.[0]?.Tasks?.[0]?.Config?.image === batch.TaskGroups[0].Tasks[0].Config.image)
        await nomad.deregister(batch.ID);
    }
    throw error;
  }
  try {
    const node = await waitForAllocation(nomad, batch.ID, allocations => {
      const allocation = allocations[0];
      if (!allocation) return false;
      expect(allocations.length === 1 && uuidPattern.test(allocation.NodeID) &&
        allocation.NodeID !== source.NodeID && !['failed', 'lost', 'unknown'].includes(allocation.ClientStatus),
      'Image preparation failed on the alternate client; the running driver was not stopped', 409, 'prewarm_failed');
      const task = allocation.TaskStates?.warm;
      if (allocation.ClientStatus !== 'complete') return false;
      expect(task?.State === 'dead' && task.Failed === false && Date.parse(task.StartedAt) > 0 &&
        task.Events?.some(e => e.Type === 'Terminated' && e.ExitCode === 0),
      'The alternate client did not confirm a successful image preparation', 409, 'prewarm_failed');
      return allocation.NodeID;
    }, 300000, 'Alternate client did not finish preparing the image; the current driver was not stopped');
    job.TaskGroups[0].Constraints.push(pin(node));
    job.Meta.hub_handoff = JSON.stringify({ source: source.NodeID, allocation: source.ID, target: node });
  } finally {
    // Unique batch ID, no secrets or driver entrypoint; terminal batch jobs are also GC'd by Nomad.
    await nomad.deregister(batch.ID);
  }
}

// The marker stays inert after removing the temporary constraint. Changing job metadata while
// removing the pin would itself replace the new allocation.
export function handoff(job) {
  if (!job.Meta.hub_handoff) return null;
  const constraints = job.TaskGroups[0].Constraints;
  const constraint = constraints.find(c => c.LTarget === nodeAttribute && c.Operand === '=');
  if (!constraint) return null;
  let state;
  try { state = JSON.parse(job.Meta.hub_handoff); } catch { /* rejected below */ }
  expect(state && [state.source, state.target, state.allocation].every(id => uuidPattern.test(id)) &&
    state.target !== state.source && constraint.RTarget === state.target, 'Invalid handoff metadata', 409, 'job_drift');
  return state;
}

export function unpin(job) {
  job.TaskGroups[0].Constraints = job.TaskGroups[0].Constraints.filter(c => c.LTarget !== nodeAttribute);
}

export async function awaitExit(nomad, job, state) {
  await waitForAllocation(nomad, job.ID, allocations => {
    const source = allocations.find(a => a.ID === state.allocation && a.NodeID === state.source);
    expect(source && allocations.every(a => !['unknown', 'lost'].includes(a.ClientStatus)),
      'Cannot confirm the old driver exited; activation is paused', 409, 'handoff_exit_unknown');
    const task = source.TaskStates?.driver;
    return allocations.every(terminal) && task?.State === 'dead' && Date.parse(task.FinishedAt) > 0;
  }, 30000, 'Still waiting for the old driver to exit; activation is paused');
}

export async function awaitPlacement(nomad, job, state) {
  await waitForAllocation(nomad, job.ID, allocations => {
    return allocations.some(a => a.NodeID === state.target && a.JobVersion === job.Version &&
      a.DesiredStatus === 'run' && a.ClientStatus === 'running' && a.TaskStates?.driver?.State === 'running');
  }, 60000, 'The replacement has not started on the prepared client; inspect its allocation before retrying');
}
