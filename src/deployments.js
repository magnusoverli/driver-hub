import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { expect, RequestError } from './errors.js';
import { createJob, jobDisplayName } from './job.js';
import { withSiteTrust } from './videoipath-trust.js';
import { approvalResult } from './inventory-reader.js';
import { imageKey } from './images.js';
import { parseTag } from './release.js';
import { observationDeadline, placementIssues, requireSecureNomad } from './nomad.js';
import { fingerprint, uuidPattern } from './request-key.js';
import { selectProfile, validateNodeId } from './deployment-inputs.js';
import { normalizeLabel } from './labels.js';
import { isObject, standbyProtocols } from './settings.js';
import { backupImageClient, IMAGE_HOST, IMAGE_JOB } from './image-distribution.js';
import { awaitExit, awaitPlacement, handoff, prepareDestination, previewPreparation, unpin, updateSource } from './prewarm.js';

const managed = job => job?.Meta?.managed_by === 'driver-hub';
const running = job => !job.Stop && job.TaskGroups[0].Count > 0;
const coordinated = job => standbyProtocols.includes(job.Meta?.standby);
const terminal = a => ['complete', 'failed'].includes(a.ClientStatus);
const retiredLost = a => a.ClientStatus === 'lost' && a.DesiredStatus === 'stop';
const releaseRef = spec => `${spec.driverId}/${spec.version}`;

function metadata(job) {
  const invalid = () => new RequestError(409, 'Managed Nomad job has unexpected metadata or task layout', 'job_drift');
  let spec, previous;
  try { spec = JSON.parse(job.Meta.spec); previous = JSON.parse(job.Meta.previous ?? 'null'); }
  catch { throw invalid(); }
  if (!spec || typeof spec.driverId !== 'string' || typeof spec.version !== 'string' ||
    !uuidPattern.test(spec.nodeId) || `driverhub-${spec.nodeId}` !== job.ID ||
    !parseTag(`drivers/${spec.driverId}/v${spec.version}`) ||
    (spec.videoIPath && (typeof spec.videoIPath.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(spec.videoIPath.id))) ||
    (previous !== null && (previous.nodeId !== spec.nodeId || previous.driverId !== spec.driverId ||
      !parseTag(`drivers/${previous.driverId}/v${previous.version}`))) ||
    (job.Meta.hub_schema !== undefined && job.Meta.hub_schema !== '1')) throw invalid();
  return { spec, previous };
}

async function mapLimited(items, limit, run) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const index = next++; results[index] = await run(items[index]); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Nomad reports task times as RFC 3339 strings; the zero time means "never".
function isoTime(value) {
  if (typeof value !== 'string' || value.startsWith('0001-')) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

const eventType = /^[A-Za-z][A-Za-z -]{0,47}$/;
// Nomad matches job datacenters as globs, where * stands for any run of characters.
function datacenterMatches(patterns, datacenter) {
  if (typeof datacenter !== 'string') return false;
  return (patterns ?? ['*']).some(pattern => new RegExp(`^${pattern.split('*').map(part =>
    part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(datacenter));
}

// A Nomad client name, kept with a change's result as where it runs.
const hostPattern = /^[A-Za-z0-9][\w.-]{0,99}$/;

// Nomad's explanation of a task event, as its UI shows it: one line, bounded, without control characters.
function eventText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\p{Cc}+/gu, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 500);
}

// The driver task's newest events, newest last: what Nomad did and why it failed, if it did.
function taskEvents(a) {
  const events = a.TaskStates?.driver?.Events;
  if (!Array.isArray(events)) return [];
  return events.slice(-10).flatMap(e => {
    if (!eventType.test(e?.Type ?? '')) return [];
    const message = [e.DisplayMessage, e.DriverError, e.SetupError, e.ValidationError, e.DownloadError,
      e.KillReason, e.RestartReason, e.Message].map(eventText).find(Boolean);
    // Nomad event times are Unix nanoseconds.
    const time = Number.isSafeInteger(Math.floor(e.Time / 1e6)) && e.Time > 0 ? new Date(Math.floor(e.Time / 1e6)) : null;
    return [{ type: e.Type, ...(message && { message }), ...(time && !Number.isNaN(time.getTime()) && { time: time.toISOString() }),
      ...(Number.isSafeInteger(e.ExitCode) && e.ExitCode !== 0 && { exitCode: e.ExitCode }),
      ...(e.FailsTask === true && { failsTask: true }) }];
  });
}

function allocationView(a) {
  const event = a.TaskStates?.driver?.Events?.at(-1);
  return { id: a.ID, host: a.NodeName, desired: a.DesiredStatus, status: a.ClientStatus, jobVersion: a.JobVersion,
    ...(event && eventType.test(event.Type) && { lastEvent: event.Type }),
    taskState: a.TaskStates?.driver?.State, restarts: a.TaskStates?.driver?.Restarts,
    ...(isoTime(a.TaskStates?.driver?.StartedAt) && { startedAt: isoTime(a.TaskStates.driver.StartedAt) }),
    ...(isoTime(a.TaskStates?.driver?.FinishedAt) && { finishedAt: isoTime(a.TaskStates.driver.FinishedAt) }),
    ...(eventText(a.ClientDescription) && { description: eventText(a.ClientDescription) }) };
}

// The allocation an operator means by "where it runs": the newest one Nomad still wants running.
function currentAllocation(allocations, stopping) {
  const wanted = allocations.filter(a => a.DesiredStatus === 'run' || (stopping && a.ClientStatus === 'running'))
    .sort((a, b) => (b.JobVersion ?? 0) - (a.JobVersion ?? 0) || (b.CreateIndex ?? 0) - (a.CreateIndex ?? 0));
  if (!wanted.length) return null;
  const current = wanted[0];
  const view = allocationView(current);
  const needsEvents = ['failed', 'lost'].includes(view.status) ||
    ((view.status === 'pending' || view.taskState === 'pending') && view.restarts > 0);
  return { ...view, ...(needsEvents && { events: taskEvents(current) }) };
}

function jobId(nodeId) {
  validateNodeId(nodeId);
  return `driverhub-${nodeId}`;
}

function deviceReport(check, observedAt) {
  // Nomad sets StatusCode only after an HTTP response. A refused connection,
  // timeout, or generic 503 says nothing about the physical device.
  if (check.Status === 'success' && check.StatusCode === 200) return { state: 'connected', observedAt };
  if (typeof check.Output !== 'string' || Buffer.byteLength(check.Output) > 2048) return { state: 'unknown', observedAt };
  let body;
  try { body = JSON.parse(check.Output); } catch { return { state: 'unknown', observedAt }; }
  const connected = check.Status === 'success' && check.StatusCode === 203 && body?.state === 'connected';
  const disconnected = check.Status === 'failure' && check.StatusCode === 503 && body?.state === 'disconnected';
  if (!connected && !disconnected) return { state: 'unknown', observedAt };
  const lastExchangeAt = isoTime(body.lastExchangeAt), detail = eventText(body.detail);
  return { state: body.state, observedAt, ...(detail && { detail }),
    ...(lastExchangeAt && Date.parse(lastExchangeAt) <= Date.parse(observedAt) + 999 && { lastExchangeAt }) };
}

// Fleet reads can spend several seconds waiting for other devices. Expire each
// upstream observation against its own timestamp, not the HTTP response time.
function freshObservation(row) {
  const now = Date.now();
  const expired = at => at && now - Date.parse(at) >= 30_000;
  if (expired(row.approvalEvidence.observedAt))
    Object.assign(row, approvalResult('unknown', 'stale_observation', row.approvalEvidence.observedAt, row.approvalEvidence.endpoint));
  if (expired(row.deviceConnection?.observedAt)) row.deviceConnection = { state: 'unknown' };
  if (expired(row.communicationEvidence.observedAt)) {
    delete row.readyStandbys;
    delete row.standbyAllocationIds;
    if (row.replicaCount !== undefined && 'allocation' in row) row.allocation = null;
    row.communication = 'unknown';
    row.communicationEvidence = { state: 'unknown', reason: 'stale_observation' };
  }
  if (row.standbyReports) {
    row.standbyReports = row.standbyReports.filter(report => !expired(report.observedAt));
    row.standbyAllocationIds = row.standbyReports.map(report => report.allocationId);
    row.readyStandbys = row.standbyReports.length;
  }
  return row;
}

function unknownChecks(reason, combined, deviceCheck) {
  return { communication: 'unknown', communicationEvidence: {
    state: 'unknown', reason: combined ? reason : 'no_control_check'
  }, ...(deviceCheck && { deviceConnection: { state: 'unknown' } }) };
}

async function checkEvidence(nomad, job, allocations, { verifyRollout = false } = {}) {
  const group = job.TaskGroups[0];
  const declared = group.Tasks[0].Services?.flatMap(service => service.Checks ?? []) ?? [];
  const deviceCheck = declared.some(check => check.Name === 'device-connection');
  const combined = !deviceCheck || declared.some(check => check.Name === 'driver-communication');
  const groupEvidence = coordinated(job) ? { replicaCount: group.Count,
    lostAllocations: allocations.filter(retiredLost).length } : {};
  const unknown = reason => ({ ...groupEvidence, ...unknownChecks(reason, combined, deviceCheck) });
  if (!running(job)) return unknown('stopped');
  if (!group.Tasks[0].Services?.length) return unknown('no_control_check');
  const active = allocations.filter(a => a.DesiredStatus === 'run' && a.ClientStatus === 'running');
  if (coordinated(job)) {
    if (verifyRollout && allocations.some(a => !terminal(a) && !retiredLost(a) &&
      (a.JobVersion !== job.Version || a.DesiredStatus !== 'run')))
      return unknown('no_single_current_allocation');
    const current = a => a.JobVersion === job.Version && a.DesiredStatus === 'run';
    const retiring = allocations.filter(a => !terminal(a) && !current(a));
    const candidates = allocations.filter(a => a.ClientStatus === 'running');
    // Retiring processes can still report communication. Include such observations in
    // conflict detection, but never attribute current placement or standby readiness to them.
    const reports = await Promise.all(candidates.map(a => allocationEvidence(nomad, a, { combined, deviceCheck, afterStart: true })));
    const currentReports = reports.filter((_, i) => current(candidates[i]));
    if (!verifyRollout) {
      groupEvidence.runningReplicas = candidates.filter(current).length;
      groupEvidence.retiringAllocations = retiring.map(allocationView);
    }
    const connected = reports.filter(r => r.communication === 'driver-reports-connected');
    // A passive process deliberately fails /control. Do not attribute its check to the owner.
    const readyStandbys = currentReports.filter(r => readyRole(r) === 'standby');
    if (!verifyRollout && readyStandbys.length) {
      groupEvidence.standbyReports = readyStandbys.map(r => ({
        allocationId: r.communicationEvidence.allocationId,
        observedAt: [r.communicationEvidence.observedAt, r.standbyCheck.observedAt].sort()[0]
      }));
      groupEvidence.readyStandbys = readyStandbys.length;
      groupEvidence.standbyAllocationIds = readyStandbys.map(r => r.communicationEvidence.allocationId);
    }
    if (connected.length > 1) {
      const conflict = unknown('conflicting_active_reports');
      conflict.communicationEvidence.observedAt = connected.map(r => r.communicationEvidence.observedAt).sort()[0];
      return conflict;
    }
    if (connected.length !== 1 || !currentReports.includes(connected[0]) || readyRole(connected[0]) !== 'owner' ||
      (verifyRollout && reports.some(r => r.communication === 'unknown')))
      return unknown('no_single_current_allocation');
    const { standbyCheck, ...owner } = connected[0];
    // The aggregate is only as fresh as the checks that established it. Fleet
    // reads and the browser cache can outlive an individual probe's remaining TTL.
    const timestamps = [owner.communicationEvidence.observedAt, standbyCheck.observedAt];
    if (verifyRollout) timestamps.push(...readyStandbys.flatMap(r => [r.communicationEvidence.observedAt, r.standbyCheck.observedAt]));
    const observedAt = timestamps.sort()[0];
    if (Date.now() - Date.parse(observedAt) >= 30000) return unknown('stale_observation');
    return { ...groupEvidence, ...owner, communicationEvidence: { ...owner.communicationEvidence, observedAt },
      readyStandbys: readyStandbys.length, standbyAllocationIds: readyStandbys.map(r => r.communicationEvidence.allocationId) };
  }
  if (active.length !== 1 || active[0].JobVersion !== job.Version ||
    allocations.some(a => a !== active[0] && !terminal(a))) return unknown('no_single_current_allocation');
  return allocationEvidence(nomad, active[0], { combined, deviceCheck });
}

// Both probes must be fresh and complementary. Two successes can straddle a handoff.
function readyRole(report) {
  if (!report.standbyCheck || !report.communicationEvidence.observedAt ||
    [report.standbyCheck.observedAt, report.communicationEvidence.observedAt].some(at => Date.now() - Date.parse(at) >= 30000)) return null;
  if (report.communication === 'driver-reports-connected' && !report.standbyCheck.success) return 'owner';
  if (report.communication === 'check-failed' && report.standbyCheck.success) return 'standby';
  return null;
}

async function allocationEvidence(nomad, allocation, { combined = true, deviceCheck = false, afterStart = false }) {
  const allocationId = allocation.ID;
  const startedAt = Date.parse(allocation.TaskStates?.driver?.StartedAt);
  let checks;
  try {
    checks = await nomad.checks(allocationId);
  } catch (error) {
    if (error instanceof RequestError && error.status === 502) return unknownChecks('check_unavailable', combined, deviceCheck);
    throw error;
  }
  const result = unknownChecks('no_observation', combined, deviceCheck);
  for (const observed of Object.values(checks ?? {})) {
    if (observed?.Task !== 'driver' || !Number.isFinite(observed.Timestamp)) continue;
    const age = Date.now() / 1000 - observed.Timestamp;
    const reason = age < 0 || age >= 30 || (afterStart && observed.Timestamp * 1000 < startedAt) ? 'stale_observation' :
      ['success', 'failure'].includes(observed.Status) ? 'fresh_observation' : 'check_pending';
    if (reason !== 'fresh_observation') {
      if (combined && observed.Check === 'driver-communication') result.communicationEvidence.reason = reason;
      continue;
    }
    const observedAt = new Date(observed.Timestamp * 1000).toISOString();
    if (observed.Check === 'standby-ready') result.standbyCheck = { success: observed.Status === 'success', observedAt };
    if (deviceCheck && observed.Check === 'device-connection') result.deviceConnection = deviceReport(observed, observedAt);
    if (combined && observed.Check === 'driver-communication') {
      result.communication = observed.Status === 'success' ? 'driver-reports-connected' : 'check-failed';
      result.communicationEvidence = { state: result.communication, reason, observedAt, allocationId };
    }
  }
  return result;
}

export class Deployments {
  static forSite(site, services) {
    const { nomad, videoipath, deployment } = site.state;
    // Only this non-secret snapshot is safe to carry in Nomad job metadata.
    const profile = videoipath && { id: videoipath.id, url: videoipath.url, mode: videoipath.mode };
    return new Deployments({ ...services, site, profile, nomad: site.client(nomad),
      bindingAddress: site.state.nomadClusters?.[nomad.address] ?? nomad.address, datacenters: nomad.datacenters,
      registry: IMAGE_HOST, nomadUi: deployment.nomadUiOrigin ?? nomad.address, sharedWriters: deployment.sharedWriters });
  }

  // `imageArchitectures`: client architectures Hub's image service runs on; unset, any the image has.
  constructor({ nomad, store, images, registry, datacenters, site, profile, labels, nomadUi, sharedWriters,
    imageArchitectures, inventory, bindingAddress = nomad.address }) {
    Object.assign(this, { nomad, store, images, registry, datacenters, site, profile, labels, nomadUi, sharedWriters,
      imageArchitectures, inventory, bindingAddress });
  }

  label(nodeId) {
    const record = this.record(nodeId);
    return record ? record.label ?? null : this.labels?.get(nodeId) ?? null;
  }

  get journal() { return this.site?.journal; }

  record(nodeId) { return this.journal?.find(nodeId); }

  // Only the namespace comes from the device. Credentials always belong to the current API origin.
  forRecord(record) {
    const binding = record?.binding, settings = this.site?.state?.nomad;
    if (!binding || !settings?.address || settings.address !== this.nomad.address ||
      binding.address !== this.bindingAddress || binding.namespace === this.nomad.namespace ||
      typeof binding.namespace !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(binding.namespace) ||
      record.target !== fingerprint('nomad', [binding.address, binding.namespace])) return this;
    return new Deployments({ ...this, nomad: this.site.client({ ...settings, namespace: binding.namespace }) });
  }

  forDevice(nodeId) { return this.forRecord(this.record(nodeId)); }

  // Recovery checks the default namespace plus namespaces known from this Hub's own journal.
  namespaceManagers() {
    const managers = new Map([[this.nomad.namespace, this]]);
    for (const record of this.journal?.records.values() ?? []) {
      if (managers.has(record.binding?.namespace)) continue;
      const manager = this.forRecord(record);
      managers.set(manager.nomad.namespace, manager);
    }
    return [...managers.values()];
  }

  bound(record) { return record.target === this.identity(record.nodeId).target; }

  checkBinding(record) {
    expect(this.bound(record), 'Select the Nomad target saved for this device', 409, 'target_mismatch');
  }

  checkRevision(record, revision) {
    expect(revision === record.deviceRevision, 'Reload the device before applying this change', 409,
      'revision_conflict', { deviceRevision: record.deviceRevision });
  }

  // A matching operation marker resolves a lost submit response. An unrelated Nomad
  // revision is never taken as the new desired configuration.
  effective(record, job) {
    const candidate = record.next;
    if (!candidate || !job || job.Meta?.hub_owner !== this.journal.owner ||
      job.Meta?.hub_operation !== candidate.operation) return record;
    // Releasing a placement pin must not change job metadata (that restarts the driver).
    // Its unchanged operation ID alone therefore doesn't prove the last write landed.
    const sameHandoff = Boolean(candidate.handoff) === Boolean(handoff(job));
    if (!sameHandoff && job.JobModifyIndex === record.runtimeRevision) return record;
    const { spec, previous } = this.validate(job);
    expect(sameHandoff && isDeepStrictEqual(candidate.spec, spec) && isDeepStrictEqual(candidate.previous, previous) &&
      candidate.image === job.TaskGroups[0].Tasks[0].Config.image && candidate.running === running(job),
    'The submitted job was changed externally', 409, 'job_drift');
    return this.confirmed(record, job.JobModifyIndex);
  }

  confirmed(record, revision) {
    const { next, pending, ...saved } = record;
    return { ...saved, device: next, runtimeRevision: revision,
      deviceRevision: record.deviceRevision + 1, refs: [next.spec, next.previous].filter(Boolean).map(releaseRef) };
  }

  verifyRuntime(record, job) {
    const { spec, previous } = this.validate(job);
    expect(job.Meta.hub_owner === this.journal.owner && job.JobModifyIndex === record.runtimeRevision &&
      isDeepStrictEqual(spec, record.device.spec) && isDeepStrictEqual(previous, record.device.previous) &&
      record.device.running === running(job) && record.device.image === job.TaskGroups[0].Tasks[0].Config.image &&
      (!record.device.operation || job.Meta.hub_operation === record.device.operation),
    'The Nomad job differs from the device last submitted by Hub', 409, 'job_drift');
  }

  async savedView(record, detail) {
    return freshObservation(await this.withIntegration(await this.savedRuntime(record, detail)));
  }

  inventoryEvidence(profile, nodeId, requested, overview, unavailable) {
    if (overview && requested === 'stopped') return approvalResult('unknown', 'stopped');
    return this.inventory?.observe(profile, nodeId) ?? approvalResult('unknown', unavailable);
  }

  async withIntegration({ view, profile }, { overview = false } = {}) {
    const approval = await this.inventoryEvidence(profile, view.nodeId, view.requested, overview, `runtime_${view.runtimeState}`);
    return { ...view, ...approval };
  }

  async savedRuntime(record, detail) {
    let state = 'unknown', job, allocations = [], evidence, backup;
    try {
      if (!this.bound(record)) state = 'other_target';
      else {
        job = await this.nomad.get(jobId(record.nodeId));
        record = this.effective(record, job);
        if (!job) state = 'missing';
        else {
          this.verifyRuntime(record, job);
          allocations = await this.nomad.allocations(job.ID);
          state = 'present';
          evidence = await checkEvidence(this.nomad, job, allocations);
          if (detail && running(job) && Number.isSafeInteger(job.Version)) {
            const live = allocations.filter(a => !terminal(a));
            if (live.length === 1 && live[0].ClientStatus === 'running' && live[0].DesiredStatus === 'run' &&
              live[0].TaskStates?.driver?.State === 'running' && live[0].JobVersion === job.Version)
              backup = await backupImageClient(this.nomad, job, live[0]).catch(() => null);
          }
        }
      }
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      if (error.code === 'job_drift') state = 'conflict';
      if (error.code === 'nomad_access_denied') state = 'access_denied';
    }
    const { device, nodeId } = record, { spec } = device;
    const reason = `runtime_${state}`;
    const base = { communication: 'unknown', communicationEvidence: { state: 'unknown', reason },
      ...(evidence ?? { deviceConnection: { state: 'unknown' } }),
      nodeId, driverId: spec.driverId, version: spec.version, label: record.label ?? null,
      requested: device.running ? 'running' : 'stopped', requiresOriginalStopped: device.migrated,
      revision: record.runtimeRevision ?? 0, deviceRevision: record.deviceRevision, runtimeState: state,
      runtimeObservedAt: new Date().toISOString(),
      pendingDeletion: record.deleting !== undefined, status: state === 'present' ? job.Status : state };
    const { allocation, ...placement } = await this.summaryPlacement(state === 'present' ? job : null,
      allocations, evidence?.communicationEvidence?.allocationId);
    const view = detail ? { ...spec, ...base, ...placement,
      binding: this.bound(record) ? { ...record.binding, address: this.nomad.address } : record.binding,
      image: device.image, inheritsSite: Boolean(spec.videoIPath),
      previousVersion: device.previous?.version ?? null, ...(backup && { backupImageClient: backup }),
      allocations: this.allocationDetails(allocations) } :
      { ...base, ...placement, namespace: record.binding?.namespace, allocation };
    return { view, profile: spec.videoIPath };
  }

  async summaryPlacement(job, allocations, ownerId) {
    const owner = job && coordinated(job) && allocations.find(a => a.ID === ownerId);
    const allocation = job && coordinated(job) ? (owner ? allocationView(owner) : null) :
      currentAllocation(allocations, job && !running(job));
    const missingReplica = job && coordinated(job) && allocations.filter(a =>
      a.JobVersion === job.Version && a.DesiredStatus === 'run' && a.ClientStatus === 'running').length < job.TaskGroups[0].Count;
    if (job && running(job) && (!allocation || allocation.status === 'pending' || missingReplica)) {
      try {
        const evaluations = await this.nomad.evaluations(job.ID);
        const latest = evaluations.filter(e => e.JobModifyIndex === job.JobModifyIndex)
          .sort((a, b) => b.CreateIndex - a.CreateIndex)[0];
        if (latest?.Status === 'blocked') {
          const failures = placementIssues(latest.FailedTGAllocs);
          if (failures.length) return { allocation, placementFailures: failures };
        }
      } catch (error) {
        // Evaluation access is optional. Preserve the allocation observation.
        if (!(error instanceof RequestError)) throw error;
      }
    }
    return { allocation };
  }

  identity(nodeId) {
    return { nodeId, target: fingerprint('nomad', [this.bindingAddress, this.nomad.namespace]) };
  }

  validate(job) {
    expect(managed(job) && (!job.Meta.hub_owner || job.Meta.hub_owner === this.site?.journal?.owner),
      'Job belongs to another manager', 409, 'job_drift');
    const group = job.TaskGroups?.[0], task = group?.Tasks?.[0];
    const parsed = metadata(job);
    const replicas = coordinated(job) ? parsed.spec.settings?.replicas : 1;
    expect((!coordinated(job) || ([2, 3].includes(replicas) && task?.Identity?.Env &&
      group?.Constraints?.some(c => c.Operand === 'distinct_hosts' && c.RTarget === 'true'))) &&
      job.TaskGroups?.length === 1 && group?.Name === 'device' && [0, replicas].includes(group.Count) &&
      group.Tasks?.length === 1 && task?.Name === 'driver' && task.Driver === 'docker' &&
      typeof task.Config?.image === 'string' && (!job.Namespace || job.Namespace === this.nomad.namespace),
    'Managed Nomad job has unexpected task layout', 409, 'job_drift');
    return parsed;
  }

  // Requested state and verifiable evidence, shared by the list overview and the detail view.
  async observe(job, allocations, { overview = false } = {}) {
    const { spec } = metadata(job);
    const requested = running(job) ? 'running' : 'stopped';
    const [evidence, approval] = await Promise.all([checkEvidence(this.nomad, job, allocations),
      this.inventoryEvidence(spec.videoIPath, spec.nodeId, requested, overview, 'reader_not_configured')]);
    return {
      requested,
      requiresOriginalStopped: job.Meta.migrated === 'true',
      ...evidence, ...approval
    };
  }

  // One row per managed device with what a list needs for triage. A device whose state Nomad
  // cannot report right now stays listed with unknown evidence instead of failing the whole list.
  async overview() {
    if (this.journal) {
      // A slow status reader must not consume the Nomad observation budget for the next batch of devices.
      const records = [...this.journal.records.values()].filter(r => r.device);
      const runtimes = await observationDeadline.run(AbortSignal.timeout(3000), () =>
        mapLimited(records, 8, record => this.forRecord(record).savedRuntime(record, false)));
      const rows = await mapLimited(runtimes, 8, runtime => this.withIntegration(runtime, { overview: true }));
      return rows.map(freshObservation);
    }
    const jobs = (await this.nomad.list()).filter(managed);
    return mapLimited(jobs, 8, async stub => {
      const nodeId = typeof stub.ID === 'string' && stub.ID.startsWith('driverhub-') && stub.ID.slice('driverhub-'.length);
      if (!uuidPattern.test(nodeId)) return null;
      const row = { nodeId, driverId: 'unknown', version: 'unknown', label: this.label(nodeId), status: stub.Status, revision: stub.JobModifyIndex };
      const unavailable = reason => ({ ...row, requested: null, runtimeState: 'unknown', runtimeObservedAt: new Date().toISOString(),
        requiresOriginalStopped: stub.Meta.migrated === 'true', deviceConnection: { state: 'unknown' },
        communication: 'unknown', communicationEvidence: { state: 'unknown', reason },
        ...approvalResult('unknown', reason), allocation: null });
      try {
        const { spec } = metadata(stub);
        Object.assign(row, { driverId: spec.driverId, version: spec.version });
        const job = await this.nomad.get(stub.ID);
        if (!job || !managed(job) || job.ID !== stub.ID) return unavailable('job_unavailable');
        const { spec: current } = this.validate(job);
        const allocations = await this.nomad.allocations(job.ID);
        const observation = await this.observe(job, allocations, { overview: true });
        return { ...row, driverId: current.driverId, version: current.version, status: job.Status, revision: job.JobModifyIndex, ...observation,
          ...await this.summaryPlacement(job, allocations, observation.communicationEvidence.allocationId),
          runtimeState: 'present', runtimeObservedAt: new Date().toISOString() };
      } catch (error) {
        if (error.code === 'job_drift') return unavailable('job_drift');
        if (error instanceof RequestError && error.status === 502) return unavailable('status_unavailable');
        throw error;
      }
    }).then(rows => rows.filter(Boolean).map(freshObservation));
  }

  async relabel(nodeId, label) {
    expect(this.journal || this.labels, 'Deployment labels are not configured', 503);
    expect(label !== undefined, 'Supply a label, or null to clear it', 400, 'invalid_label');
    normalizeLabel(label);
    const record = this.record(nodeId);
    if (record) {
      expect(record.deleting === undefined, 'Device deletion is pending', 409, 'cleanup_pending');
      const value = normalizeLabel(label);
      await this.journal.save({ ...record, label: value, deviceRevision: record.deviceRevision + 1 });
      return { nodeId, label: value };
    }
    await this.current(nodeId);
    return { nodeId, label: await this.labels.set(nodeId, label) ?? null };
  }

  async list() {
    if (this.journal) return [...this.journal.records.values()].filter(r => r.device).map(record => {
      const { nodeId, version, driverId } = record.device.spec;
      return { nodeId, version, driverId, label: record.label ?? null };
    });
    const jobs = await this.nomad.list();
    return jobs.filter(managed).flatMap(job => {
      try {
        const { nodeId, driverId, version } = metadata(job).spec;
        return [{ nodeId, driverId, version, status: job.Status, revision: job.JobModifyIndex }];
      } catch (error) { if (error.code === 'job_drift') return []; throw error; }
    });
  }

  async current(nodeId) {
    const record = this.record(nodeId);
    if (this.journal) {
      expect(record, 'Unknown device', 404);
      this.checkBinding(record);
    }
    const job = await this.nomad.get(jobId(nodeId));
    if (record) {
      expect(record.deleting === undefined, 'Device deletion is pending', 409, 'cleanup_pending');
      expect(job, 'The device job is missing', 409, 'job_missing');
      this.verifyRuntime(this.effective(record, job), job);
      return job;
    }
    expect(job, 'Unknown deployment', 404);
    expect(job.ID === jobId(nodeId), 'Unexpected Nomad job identity', 502);
    this.validate(job);
    return job;
  }

  async status(nodeId) {
    if (this.journal) {
      validateNodeId(nodeId);
      const record = this.record(nodeId);
      expect(record, 'Unknown device', 404);
      return observationDeadline.run(AbortSignal.timeout(3000), () => this.savedView(record, true));
    }
    const job = await this.current(nodeId);
    const allocations = await this.nomad.allocations(job.ID);
    const spec = JSON.parse(job.Meta.spec);
    const live = allocations.filter(a => !terminal(a));
    const active = running(job) && live.length === 1 && live[0].DesiredStatus === 'run' &&
      live[0].ClientStatus === 'running' && live[0].TaskStates?.driver?.State === 'running' &&
      Number.isSafeInteger(job.Version) && live[0].JobVersion === job.Version && live[0];
    const [observation, { placementFailures }, backup] = await Promise.all([this.observe(job, allocations),
      this.summaryPlacement(job, allocations),
      active ? backupImageClient(this.nomad, job, active).catch(() => null) : null]);
    return {
      ...spec, label: this.label(nodeId), revision: job.JobModifyIndex,
      // Updates keep the target saved at staging; clients need this to render the settings form.
      inheritsSite: Boolean(spec.videoIPath),
      image: job.TaskGroups[0].Tasks[0].Config.image,
      previousVersion: JSON.parse(job.Meta.previous ?? 'null')?.version ?? null,
      ...observation, ...(placementFailures && { placementFailures }), ...(backup && { backupImageClient: backup }),
      allocations: this.allocationDetails(allocations)
    };
  }

  allocationDetails(allocations) {
    return allocations.sort((a, b) => (b.CreateIndex ?? 0) - (a.CreateIndex ?? 0)).map(a => ({
        ...allocationView(a), events: taskEvents(a), ...(this.nomadUi && uuidPattern.test(a.ID) && {
          logsUrl: `${this.nomadUi}/ui/allocations/${a.ID}/driver/logs?namespace=${encodeURIComponent(this.nomad.namespace)}`
        })
      }));
  }

  // Upgrade pin-only records from this installation. A runtime scan never removes a device.
  async checkpointTarget() {
    const journal = this.site.journal;
    for (const record of journal.records.values()) {
      if (!this.bound(record) || record.deleting !== undefined || (record.device && !record.next)) continue;
      const job = await this.nomad.get(jobId(record.nodeId));
      if (!job || job.Meta?.hub_owner !== journal.owner) continue;
      if (record.device) {
        const effective = this.effective(record, job);
        if (effective !== record) await journal.save(effective);
        continue;
      }
      if (this.record(record.nodeId)) continue; // Another target already owns this identity.
      const { spec, previous } = this.validate(job);
      await journal.save({ ...record, format: 2, binding: this.binding(), deviceRevision: 1, runtimeRevision: job.JobModifyIndex,
        pending: false, device: { spec, previous, running: running(job), migrated: job.Meta.migrated === 'true',
          image: job.TaskGroups[0].Tasks[0].Config.image }, stageRequest: job.Meta.stage_request,
        label: this.label(record.nodeId), profile: spec.videoIPath?.id, index: job.Meta.registration_index,
        refs: [spec, previous].filter(Boolean).map(releaseRef) });
    }
  }

  async restoreRecords() {
    for (const manager of this.namespaceManagers()) await manager.restoreNamespace();
  }

  async restoreNamespace() {
    try { await this.checkpointTarget(); }
    catch { console.warn('Some device records could not be reconciled with Nomad; their saved state and release pins are preserved.'); }
    for (const record of this.journal.records.values()) {
      if (!this.bound(record) || !record.device?.handoff || record.deleting !== undefined) continue;
      try {
        const job = await this.current(record.nodeId);
        if (handoff(job)) await this.finishHandoff(job, this.effective(record, job));
      } catch { console.warn(`Update handoff for ${record.nodeId} is paused; inspect the device before resuming.`); }
    }
  }

  // Deletes a stopped deployment: the Nomad job with its history, Hub's label and the registration
  // Variable Hub wrote. The device's own secrets Variable and its reserved token are left alone:
  // Hub did not create the first, and the second is removed from the site's pool explicitly.
  async remove(nodeId, revision) {
    expect(!this.sharedWriters, 'Purge requires exclusive management of this Nomad namespace', 409, 'shared_writers');
    const identity = this.identity(nodeId), journal = this.site?.journal;
    let record = journal?.get(identity);
    if (this.journal) {
      const saved = this.record(nodeId);
      if (saved) this.checkBinding(saved);
      expect(record?.device || record?.deleting !== undefined, 'Unknown device', 404);
    }
    const id = jobId(nodeId);
    const job = await this.nomad.get(id);
    if (record?.device) {
      record = this.effective(record, job);
      if (job) this.verifyRuntime(record, job);
      expect(revision === (record.runtimeRevision ?? 0), 'Reload the current device revision', 409, 'revision_conflict');
    }
    if (job) {
      const { spec, previous } = this.validate(job);
      expect(job.ID === id && Number.isSafeInteger(revision) && revision === job.JobModifyIndex,
        'Supply the current deployment revision', 409, 'revision_conflict', { currentRevision: job.JobModifyIndex });
      expect(!running(job), 'Stop the deployment before deleting it', 409, 'deployment_running');
      const transition = handoff(job);
      if (transition) await awaitExit(this.nomad, job, transition);
      expect((await this.nomad.allocations(id)).every(terminal),
        'Nomad has not confirmed termination of all allocations; check the client before deletion', 409, 'allocation_not_stopped');
      record = { ...record, ...identity, refs: record?.refs ?? [spec, previous].filter(Boolean).map(releaseRef), deleting: revision,
        profile: spec.videoIPath?.id, index: job.Meta.registration_index };
      await journal?.save(record);
      await this.nomad.deregister(id);
    } else if (record?.device && record.deleting === undefined) {
      expect(!record.device.running && !record.next?.running, 'Recreate the job stopped before deleting this device', 409, 'deployment_running');
      if (record.runtimeRevision) {
        const allocations = await this.nomad.call(`job/${id}/allocations`, { allowMissing: true });
        expect(Array.isArray(allocations) && allocations.every(terminal),
          'Cannot confirm allocation termination. Restore the stopped job before deleting the device.',
          409, 'allocation_not_stopped');
      }
      record = { ...record, deleting: revision };
      await journal.save(record);
    } else {
      expect(record && record.deleting === revision, 'Unknown deployment', 404);
    }
    let registrationVariable = 'none';
    if (record.profile) {
      try {
        registrationVariable = await this.nomad.removeRegistrationToken({ ID: id, Meta: { registration_index: record.index } },
          `vip_${record.profile}`);
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        registrationVariable = 'failed';
      }
    }
    if (this.labels) await this.labels.set(nodeId, null);
    if (registrationVariable !== 'failed') await journal?.forget(identity);
    return { nodeId, deleted: true, registrationVariable };
  }

  // Deployments that run a release now or keep it to roll back to.
  async usage(driverId, version) {
    if (this.journal) {
      const ref = `${driverId}/${version}`;
      const pins = [...this.journal.records.values()].filter(record => record.refs.includes(ref)).map(record => {
        let use = 'unconfirmed';
        if (record.device && this.forRecord(record).bound(record) && !record.pending && record.deleting === undefined)
          use = releaseRef(record.device.spec) === ref ? 'current' : 'previous';
        return { nodeId: record.nodeId, use };
      });
      if (pins.length) return pins;
    }
    const jobs = (await this.nomad.list()).filter(managed);
    const uses = jobs.flatMap(job => {
      const { spec, previous } = metadata(job);
      const uses = [];
      if (spec.driverId === driverId && spec.version === version) uses.push({ nodeId: spec.nodeId, use: 'current' });
      if (previous?.driverId === driverId && previous.version === version) uses.push({ nodeId: spec.nodeId, use: 'previous' });
      return uses;
    });
    return uses;
  }

  async evaluations(nodeId) {
    const job = await this.current(nodeId);
    const evaluations = await this.nomad.evaluations(job.ID);
    return evaluations.sort((a, b) => b.CreateIndex - a.CreateIndex).slice(0, 50).map(e => ({
      id: e.ID, status: e.Status, trigger: e.TriggeredBy, revision: e.JobModifyIndex,
      placementFailures: placementIssues(e.FailedTGAllocs)
    }));
  }

  async rollout(nodeId) {
    const job = await this.current(nodeId);
    const rollout = await this.nomad.call(`job/${job.ID}/deployment`, { allowMissing: true });
    if (!rollout || rollout.JobID !== job.ID || rollout.JobVersion !== job.Version ||
      rollout.Namespace !== this.nomad.namespace) return null;
    expect(typeof rollout.Status === 'string' && typeof rollout.ID === 'string', 'Invalid Nomad rollout', 502);
    return { id: rollout.ID, jobVersion: rollout.JobVersion, status: rollout.Status };
  }

  // Nomad persists manual deployment health. After a Hub restart, resume from the
  // current deployment and its unmarked allocations, never from a saved write request.
  async advanceStandbyRollouts() {
    if (!this.nomad.address) return;
    const results = await Promise.allSettled(this.namespaceManagers().map(manager => manager.advanceNamespaceRollouts()));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }

  async advanceNamespaceRollouts() {
    if (this.journal && ![...this.journal.records.values()].some(r => this.bound(r) &&
      [r.device, r.next].some(d => d?.running && d.spec.settings?.replicas > 1))) return;
    const query = new URLSearchParams({ filter: 'Status == "running" and JobID matches "^driverhub-"' });
    const deployments = await this.nomad.collection(`deployments?${query}`);
    await mapLimited(deployments, 4, async rollout => {
      const nodeId = rollout.JobID?.slice('driverhub-'.length);
      if (rollout.Status !== 'running' || rollout.Namespace !== this.nomad.namespace ||
        !uuidPattern.test(rollout.ID) || !uuidPattern.test(nodeId) || rollout.JobID !== jobId(nodeId) ||
        (this.journal && !this.record(nodeId))) return;
      try {
        const job = await this.current(nodeId);
        if (!coordinated(job) || !running(job) || job.TaskGroups[0].Update?.HealthCheck !== 'manual' ||
          job.Version !== rollout.JobVersion || job.JobModifyIndex !== rollout.JobSpecModifyIndex) return;
        const candidates = (await this.nomad.collection(`deployment/allocations/${rollout.ID}`)).filter(a =>
          a.JobID === job.ID && a.Namespace === job.Namespace && a.JobVersion === job.Version && uuidPattern.test(a.ID) &&
          a.DesiredStatus === 'run' && a.ClientStatus === 'running' && a.TaskStates?.driver?.State === 'running' &&
          a.DeploymentStatus?.Healthy == null);
        const reports = await Promise.all(candidates.map(a => allocationEvidence(this.nomad, a, { afterStart: true })));
        const healthy = candidates.filter((_, i) => readyRole(reports[i])).map(a => a.ID);
        if (healthy.length) await this.nomad.call(`deployment/allocation-health/${rollout.ID}`, {
          method: 'PUT', body: { DeploymentID: rollout.ID, HealthyAllocationIDs: healthy }
        });
      } catch (error) {
        // A deployment can be stopped or superseded between reads. Isolate it
        // from other jobs; a later pass re-reads state even after a lost reply.
        if (!(error instanceof RequestError)) throw error;
        console.warn(`Standby rollout ${rollout.ID} could not advance: ${error.code}`);
      }
    });
  }

  // What became of a change Nomad accepted, from the job version it created: `applied` once that
  // version runs (or, for a stop, once nothing older still runs), `failed` when its allocation
  // failed, `superseded` when a newer change replaced it first. Null while there is no answer
  // yet, including when Nomad's reply is not what Hub expects.
  async verify({ nodeId, revision, action }) {
    const record = this.record(nodeId);
    if (record) this.checkBinding(record);
    const id = jobId(nodeId);
    const history = await this.nomad.call(`job/${id}/versions`, { allowMissing: true });
    if (history === null) return { state: 'superseded', detail: 'job_missing' };
    const versions = Array.isArray(history?.Versions) ? history.Versions.filter(isObject) : null;
    if (!versions) return null;
    const newer = versions.some(v => Number.isSafeInteger(v.JobModifyIndex) && v.JobModifyIndex > revision);
    const version = versions.find(v => v.JobModifyIndex === revision);
    // Nomad keeps only recent versions; one this old was replaced before it could be checked.
    if (!version || !Number.isSafeInteger(version.Version)) return newer ? { state: 'superseded' } : null;
    const allocations = (await this.nomad.allocations(id)).filter(isObject);
    const runs = !version.Stop && (version.TaskGroups?.[0]?.Count ?? 0) > 0;
    if (!runs) {
      const active = allocations.some(a => a.DesiredStatus === 'run' && ['running', 'pending'].includes(a.ClientStatus) &&
        Number.isSafeInteger(a.JobVersion) && a.JobVersion <= version.Version);
      if (!active) return { state: 'applied' };
      return newer ? { state: 'superseded' } : null;
    }
    const own = allocations.filter(a => a.JobVersion === version.Version);
    let running = own.find(a => a.ClientStatus === 'running');
    const checks = coordinated(version) || (action === 'update' && version.Meta?.hub_handoff)
      ? version.TaskGroups[0].Tasks[0].Services?.flatMap(s => s.Checks ?? []) ?? [] : [];
    if (running && (coordinated(version) || checks.length)) {
      const evidence = await checkEvidence(this.nomad, version, allocations, { verifyRollout: true });
      const waiting = checks.some(check => (check.Name === 'driver-communication' && evidence.communication !== 'driver-reports-connected') ||
        (check.Name === 'device-connection' && evidence.deviceConnection?.state !== 'connected'));
      if (waiting || (coordinated(version) && evidence.readyStandbys !== version.TaskGroups[0].Count - 1))
        return newer ? { state: 'superseded' } : null;
      if (coordinated(version)) running = own.find(a => a.ID === evidence.communicationEvidence.allocationId);
    }
    if (running) return { state: 'applied', ...(hostPattern.test(running.NodeName ?? '') && { detail: running.NodeName }) };
    const failed = own.find(a => ['failed', 'lost'].includes(a.ClientStatus));
    if (failed) {
      const reason = taskEvents(failed).findLast(e => e.failsTask)?.type ?? failed.ClientStatus;
      return { state: 'failed', detail: reason };
    }
    // It ran, then a newer change replaced it: that change still took effect.
    const ran = own.find(a => isoTime(a.TaskStates?.driver?.StartedAt));
    if (ran && !coordinated(version) && !checks.length)
      return { state: 'applied', ...(hostPattern.test(ran.NodeName ?? '') && { detail: ran.NodeName }) };
    return newer ? { state: 'superseded' } : null;
  }

  // The Nomad clients Hub's drivers can run on: their state, how many Hub drivers each runs and
  // whether Hub's image service runs there. Reports access_denied when the token cannot read nodes.
  async clients() {
    let nodes;
    try { nodes = await this.nomad.nodes(); } catch (error) {
      if (error.code === 'nomad_access_denied') return { clients: [], reason: 'access_denied' };
      throw error;
    }
    const allocations = (await this.nomad.hubAllocations()).filter(a => isObject(a) && a.DesiredStatus === 'run' && !a.NextAllocation);
    const text = (value, fallback = null) => typeof value === 'string' && value.length <= 200 ? value : fallback;
    const clients = nodes.filter(n => isObject(n) && text(n.ID) && text(n.Name)).map(node => {
      const here = allocations.filter(a => a.NodeID === node.ID || (!a.NodeID && a.NodeName === node.Name));
      const image = here.find(a => a.JobID === IMAGE_JOB);
      return {
        id: node.ID, name: node.Name, datacenter: text(node.Datacenter, ''),
        status: ['initializing', 'ready', 'down', 'disconnected'].includes(node.Status) ? node.Status : 'unknown',
        eligible: node.SchedulingEligibility === 'eligible', draining: node.Drain === true,
        version: text(node.Version, ''), inDatacenters: datacenterMatches(this.datacenters, node.Datacenter),
        devices: here.filter(a => a.JobID !== IMAGE_JOB && !a.JobID?.startsWith('driverhub-prewarm-') &&
          a.ClientStatus === 'running').length,
        imageService: image ? (['running', 'pending', 'failed', 'lost'].includes(image.ClientStatus) ? image.ClientStatus : 'pending') : null
      };
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { clients };
  }

  async history(nodeId) {
    const job = await this.current(nodeId);
    const result = await this.nomad.versions(job.ID);
    expect(Array.isArray(result?.Versions), 'Invalid Nomad job history', 502);
    return result.Versions.filter(entry => managed(entry) && entry.ID === job.ID)
      .sort((a, b) => b.Version - a.Version).slice(0, 50).map(entry => {
        const { driverId, version } = this.validate(entry).spec;
        const group = entry.TaskGroups[0];
        return { driverId, version, jobVersion: entry.Version, revision: entry.JobModifyIndex,
          image: group.Tasks[0].Config.image, requested: running(entry) ? 'running' : 'stopped' };
      });
  }

  async plan(job, revision, options) {
    const placement = await this.nomad.plan(job, options);
    expect(placement.currentRevision === revision, 'Deployment changed; reload its revision', 409,
      'revision_conflict', { currentRevision: placement.currentRevision });
    const group = job.TaskGroups[0];
    return {
      preview: true, requested: running(job) ? 'running' : 'stopped',
      image: group.Tasks[0].Config.image, ...placement
    };
  }

  async needsExitConfirmation(job) {
    expect(job.TaskGroups[0].Count === 0, 'Stop the deployment before changing standby mode', 409, 'standby_transition');
    const allocations = await this.nomad.allocations(job.ID);
    expect(allocations.every(a => terminal(a) || retiredLost(a)),
      'Wait for the old allocations to stop before changing standby mode', 409, 'standby_transition');
    if (allocations.length) return true;
    // GC can remove even a lost allocation. Only a complete history of a job
    // staged at zero proves that there was never an old process to check.
    const versions = job.Version === 0 ? [job] : (await this.nomad.versions(job.ID))?.Versions;
    const neverStarted = Array.isArray(versions) && versions.length === job.Version + 1 &&
      versions.every((v, i) => v?.ID === job.ID && v.Version === job.Version - i && v.TaskGroups?.[0]?.Count === 0);
    return !neverStarted;
  }

  async submit(spec, previous, running, migrated, revision, preview, stageFingerprint, registrationIndex,
    { label = this.label(spec.nodeId), repair = false, saveOnly = false, prewarmSource, currentJob, replicasStopped } = {}) {
    expect(typeof spec.driverId === 'string' && typeof spec.version === 'string' &&
      parseTag(`drivers/${spec.driverId}/v${spec.version}`), 'Invalid driver identity or version');
    expect(this.registry, 'Image distribution is not configured', 503, 'image_host_missing');
    const release = await this.store.load(spec.driverId, spec.version, { resolveSoftwareVersion: true });
    expect(release, 'Release must be retained before deployment', 404);
    // Seed the advertised name at setup. Save it with the driver settings so recovery
    // and rollback reproduce it independently of subsequent Hub-only renames.
    if (revision === 0 && !repair && label && isObject(spec.settings)) {
      const field = release.configuration.inputs.find(f => f.env === 'DRIVER_DEVICE_LABEL' && f.type === 'string' && !f.secret);
      if (field && !Object.hasOwn(spec.settings, field.name)) {
        spec = { ...spec, settings: { ...spec.settings, [field.name]: label } };
      }
    }
    const key = imageKey(release.record);
    const image = `${this.registry}/driverhub/${key}@${release.record.image.digest}`;
    const job = createJob({ spec, previous, running, migrated, image, release, label,
      namespace: this.nomad.namespace, datacenters: this.datacenters, architectures: this.imageArchitectures });
    const requiresExitConfirmation = currentJob && job.Meta.standby !== currentJob.Meta?.standby &&
      await this.needsExitConfirmation(currentJob);
    expect(preview || !requiresExitConfirmation || replicasStopped === true,
      'Confirm on the old clients that every driver process has exited before changing standby mode',
      409, 'standby_exit_unconfirmed');
    // Prewarming pins the entire group to one client, incompatible with distinct-host replicas.
    if (coordinated(job)) prewarmSource = undefined;
    if (revision === 0 && spec.videoIPath && !repair) this.site.checkAvailable(spec.videoIPath.id, spec.nodeId);
    if (stageFingerprint) job.Meta.stage_request = stageFingerprint;
    const journal = this.site?.journal, identity = this.identity(spec.nodeId);
    if (journal) job.Meta.hub_owner = journal.owner;
    if (registrationIndex) job.Meta.registration_index = registrationIndex;
    const prior = journal?.get(identity);
    const pinnedImage = version => {
      if (!version || !prior?.device) return undefined;
      if (version === prior.device.spec.version) return prior.device.image;
      if (version === prior.device.previous?.version) return prior.device.previousImage;
    };
    const expected = pinnedImage(spec.version);
    expect(!expected || image === expected, 'Saved release digest does not match the retained image', 409, 'release_changed');
    if (prewarmSource) {
      const source = await updateSource(this.nomad, prewarmSource);
      if (preview) {
        const plan = await this.plan(job, revision);
        return plan.schedulable ? { ...plan, ...await previewPreparation(this.nomad, job, source) } : plan;
      }
      await this.images.publish(release.record, this.store.archivePath(spec.driverId, spec.version));
      await prepareDestination(this.nomad, job, source);
      const plan = await this.plan(job, revision, { noPreemption: true });
      expect(plan.schedulable, 'Nomad cannot place the replacement on the prepared client', 409, 'placement_failed', plan);
      const currentSource = await updateSource(this.nomad, prewarmSource);
      expect(currentSource.ID === source.ID && currentSource.NodeID === source.NodeID,
        'The running allocation changed during preparation; review the update again', 409, 'revision_conflict');
      // The first revision atomically stages the replacement AND requests zero instances.
      // Its durable predecessor and target survive an interrupted stop or a lost response.
      job.TaskGroups[0].Count = 0;
      running = false;
    } else if (preview) return { ...await this.plan(job, revision), ...(requiresExitConfirmation && { requiresExitConfirmation }) };
    const next = { spec, previous, previousImage: pinnedImage(previous?.version), running, migrated, image, operation: randomUUID() };
    if (prewarmSource) next.handoff = true;
    let pending = await this.beginSubmission(job, prior, next, label);
    if (saveOnly) {
      if (spec.videoIPath) await this.site.claim(spec.videoIPath.id, spec.nodeId);
      await journal.save({ ...pending, next: undefined, pending: false, deviceRevision: 1 });
      return { nodeId: spec.nodeId, image, revision: 0, deviceRevision: 1 };
    }
    if (!prewarmSource) await this.images.publish(release.record, this.store.archivePath(spec.driverId, spec.version));
    const provision = async () => {
      if (revision === 0 && spec.videoIPath) {
        if (repair && spec.videoIPath.id !== this.profile?.id) {
          const variable = await this.nomad.variable(`nomad/jobs/${job.ID}/device/driver`);
          expect(variable && String(variable.ModifyIndex) === prior.index &&
            Object.hasOwn(variable.Items, `vip_${spec.videoIPath.id}`),
          'Cannot verify the original registration credential on this target', 409, 'registration_missing');
          return;
        }
        const token = await this.site.claim(spec.videoIPath.id, spec.nodeId);
        const saved = await this.nomad.ensureRegistrationToken(job.ID, `vip_${spec.videoIPath.id}`, token);
        const index = saved ?? ((prior?.profile === spec.videoIPath.id && prior.index) || 'borrowed');
        job.Meta.registration_index = index;
        pending = { ...pending, profile: spec.videoIPath.id, index };
        await journal?.save(pending);
      }
    };
    const result = await this.nomad.submit(job, revision, provision);
    const saved = journal && this.confirmed(pending, result.revision);
    if (saved) await journal.save(saved);
    if (prewarmSource) return this.finishHandoff(await this.atRevision(spec.nodeId, result.revision), saved);
    return { nodeId: spec.nodeId, image, ...result, ...(saved && { deviceRevision: saved.deviceRevision }) };
  }

  async atRevision(nodeId, revision) {
    const job = await this.current(nodeId);
    expect(job.JobModifyIndex === revision, 'Deployment changed during handoff', 409, 'revision_conflict');
    return job;
  }

  async finishHandoff(job, saved) {
    const state = handoff(job);
    const { nodeId } = metadata(job).spec;
    if (!running(job)) {
      await awaitExit(this.nomad, job, state);
      job.TaskGroups[0].Count = 1;
      const started = await this.submitRuntime(job, saved, job.JobModifyIndex);
      job = await this.atRevision(nodeId, started.revision);
      saved = this.record(nodeId);
    }
    await awaitPlacement(this.nomad, job, state);
    unpin(job);
    const result = await this.submitRuntime(job, saved, job.JobModifyIndex, true);
    return { ...result, image: job.TaskGroups[0].Tasks[0].Config.image };
  }

  binding() { return { address: this.bindingAddress, namespace: this.nomad.namespace }; }

  async beginSubmission(job, prior, next, label) {
    if (!this.journal) return null;
    job.Meta.hub_operation = next.operation;
    const refs = [next.spec, next.previous].filter(Boolean).map(releaseRef);
    const record = { ...prior, ...this.identity(next.spec.nodeId), binding: this.binding(), format: 2, pending: true,
      label: label ?? null, stageRequest: job.Meta.stage_request, profile: next.spec.videoIPath?.id,
      deviceRevision: prior?.deviceRevision ?? 0, device: prior?.device ?? next, next,
      refs: [...new Set([...refs, ...(prior?.refs ?? [])])] };
    await this.journal.save(record);
    return record;
  }

  async stage(input, preview = false, key) {
    // Replays refer to the original device even if the default namespace has since changed.
    const manager = this.forDevice(input.nodeId ?? key);
    if (manager !== this) return manager.stage(input, preview, key);
    const label = normalizeLabel(input.label);
    expect(label === undefined || this.journal || this.labels, 'Deployment labels are not configured', 503);
    const result = await this.register(input, preview, key, label);
    // A replay may update the Hub label without submitting the job again.
    if (!preview && label !== undefined) {
      const record = this.record(result.nodeId);
      if (record && record.label !== label) {
        result.deviceRevision = record.deviceRevision + 1;
        await this.journal.save({ ...record, label, deviceRevision: result.deviceRevision });
      } else if (!record) await this.labels.set(result.nodeId, label);
    }
    return result;
  }

  async register(input, preview, key, label) {
    expect(input.saveOnly === undefined || (typeof input.saveOnly === 'boolean' && this.journal && !preview),
      'Save-only creation needs Hub storage and cannot be combined with a Nomad preview');
    expect(!this.journal || this.nomad.address, 'Configure the target for this device first', 409, 'nomad_not_configured');
    const migrated = input.nodeId !== undefined;
    // For a new device a client-selected random UUID can also be its stable node ID.
    // Unlike an explicitly supplied migration nodeId this never implies an original driver.
    expect(!(migrated && key !== undefined), 'For migrations use nodeId instead of Idempotency-Key');
    const nodeId = migrated ? input.nodeId : key ?? randomUUID();
    const id = jobId(nodeId);
    const spec = { nodeId, driverId: input.driverId, version: input.version, settings: input.settings ?? {} };
    const signature = key && fingerprint('stage', input.inheritSite === undefined ? spec : { ...spec, inheritSite: input.inheritSite });
    const saved = this.record(nodeId);
    if (saved) {
      this.checkBinding(saved);
      expect(saved.deleting === undefined, 'Finish the previous deployment deletion', 409, 'cleanup_pending');
      expect(!preview && signature && saved.stageRequest === signature, 'Device already exists', 409, 'deployment_exists');
      let record = saved;
      if (!record.runtimeRevision && !input.saveOnly) {
        const job = await this.nomad.get(id);
        if (!job) return this.recreate(nodeId, record.deviceRevision, false, false);
        record = this.effective(saved, job);
        this.verifyRuntime(record, job);
        await this.journal.save(record);
      }
      return { nodeId, revision: record.runtimeRevision ?? 0, deviceRevision: record.deviceRevision,
        replayed: true, image: record.device.image };
    }
    const replay = job => {
      expect(!preview && signature && managed(job) && job.Meta.stage_request === signature,
        'Deployment already exists', 409, 'deployment_exists');
      return { nodeId, revision: job.JobModifyIndex, replayed: true, image: job.TaskGroups[0].Tasks[0].Config.image };
    };
    const existing = this.journal ? null : await this.nomad.get(id);
    if (existing) {
      this.validate(existing);
      return replay(existing);
    }
    expect(![...(this.journal?.records.values() ?? [])].some(record => record.nodeId === nodeId),
      'Resolve the existing device reservation before reusing this ID', 409, 'cleanup_pending');
    const profile = selectProfile(input.inheritSite, this.profile);
    if (profile) {
      expect(preview || key || migrated, 'Supply Idempotency-Key when staging a new site-managed device');
      requireSecureNomad(this.nomad.address, this.nomad.plainHttp);
      spec.videoIPath = await withSiteTrust(profile);
    }
    try {
      return await this.submit(spec, null, false, migrated, 0, preview, signature, undefined, { label, saveOnly: input.saveOnly });
    } catch (error) {
      if (this.journal || !signature || error.code !== 'revision_conflict' || preview) throw error;
      const winner = await this.nomad.get(id);
      if (!winner) throw error;
      this.validate(winner);
      return replay(winner);
    }
  }

  async recreate(nodeId, deviceRevision, preview = false, requireConfirmation = true) {
    const record = this.record(nodeId);
    expect(record, 'Unknown device', 404);
    this.checkBinding(record);
    this.checkRevision(record, deviceRevision);
    expect(record.deleting === undefined, 'Device deletion is pending', 409, 'cleanup_pending');
    expect(!await this.nomad.get(jobId(nodeId)), 'Job already exists; reload its runtime state', 409, 'revision_conflict');
    const { spec, previous, migrated } = record.device;
    return this.submit(spec, previous, false, migrated || (requireConfirmation && Boolean(record.runtimeRevision)),
      0, preview, record.stageRequest, record.index, { label: record.label, repair: true });
  }

  async supplySecret(nodeId, { deviceRevision, key, value }) {
    const job = await this.current(nodeId);
    const record = this.effective(this.record(nodeId), job);
    this.checkRevision(record, deviceRevision);
    expect(!running(job), 'Stop the device before replacing a secret', 409, 'deployment_running');
    expect((await this.nomad.allocations(job.ID)).every(terminal),
      'Wait for the driver allocation to terminate before replacing a secret', 409, 'allocation_not_stopped');
    expect(typeof key === 'string' && /^[A-Za-z_][A-Za-z_0-9]{0,127}$/.test(key) &&
      Object.values(record.device.spec.settings).some(setting => setting?.secretRef === key),
    'Choose a secret referenced by this device');
    expect(typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 8192,
      'Supply a secret of at most 8192 bytes');
    requireSecureNomad(this.nomad.address, this.nomad.plainHttp);
    const path = `nomad/jobs/${job.ID}`;
    const variable = await this.nomad.variable(path);
    await this.nomad.call(`var/${path}?cas=${variable?.ModifyIndex ?? 0}`, { method: 'PUT',
      body: { Path: path, Items: { ...variable?.Items, [key]: value } },
      valid: result => result?.Path === path && Number.isSafeInteger(result.ModifyIndex) });
    return { nodeId, saved: true };
  }

  async logs(nodeId, allocationId, stream) {
    expect(uuidPattern.test(allocationId) && ['stdout', 'stderr'].includes(stream), 'Invalid allocation or log stream');
    const job = await this.current(nodeId);
    expect((await this.nomad.allocations(job.ID)).some(a => a.ID === allocationId &&
      (!a.JobID || a.JobID === job.ID) && (!a.Namespace || a.Namespace === this.nomad.namespace)),
    'Allocation does not belong to this device', 404);
    return { text: await this.nomad.logs(allocationId, stream) };
  }

  async change(nodeId, action, input, preview = false) {
    const job = await this.current(nodeId);
    let saved = this.record(nodeId);
    if (saved) {
      const effective = this.effective(saved, job);
      if (input.deviceRevision !== undefined) this.checkRevision(effective, input.deviceRevision);
      if (!preview && effective !== saved) await this.journal.save(effective);
      saved = effective;
    }
    expect(Number.isSafeInteger(input.revision) && input.revision === job.JobModifyIndex,
      'Supply the current deployment revision', 409, 'revision_conflict', { currentRevision: job.JobModifyIndex });
    let spec = saved ? saved.device.spec : JSON.parse(job.Meta.spec);
    let previous = saved ? saved.device.previous : JSON.parse(job.Meta.previous ?? 'null');
    let migrated = job.Meta.migrated === 'true';
    let start = running(job);
    const transition = handoff(job);
    if (transition) {
      const resume = action === 'start' || (action === 'update' && input.version === spec.version &&
        (input.settings === undefined || isDeepStrictEqual(input.settings, spec.settings)));
      if (resume) {
        if (!preview) return this.finishHandoff(job, saved);
        job.TaskGroups[0].Count = 1;
        return this.plan(job, input.revision);
      }
      // Explicit Stop or Rollback may abandon a handoff. Never clear its exit barrier
      // while an old writer might still be running.
      expect(['stop', 'rollback'].includes(action), 'Finish or stop the current update first', 409, 'handoff_pending');
      expect(action !== 'rollback' || !start, 'Stop the replacement before rolling back an unfinished handoff',
        409, 'handoff_pending');
      if (!start && !preview) await awaitExit(this.nomad, job, transition);
      unpin(job);
    }
    if (action === 'start') {
      expect(preview || !migrated || input.originalStopped === true, 'Confirm the original external driver has stopped', 409,
        'original_stop_required');
      migrated = false;
      start = true;
    } else if (action === 'stop') {
      // Stopping must work even if release files or image storage are unavailable.
      job.TaskGroups[0].Count = 0;
      job.Stop = false;
      if (preview) return this.plan(job, input.revision);
      return this.submitRuntime(job, saved, input.revision);
    } else if (action === 'restart') {
      // A changed job meta value replaces the allocation with the same release and settings.
      expect(start, 'Start the deployment instead; it is not requested to run', 409, 'deployment_stopped');
      job.Meta = { ...job.Meta, restart_request: randomUUID() };
      if (coordinated(job)) job.TaskGroups[0].Update.HealthCheck = 'manual';
      if (preview) return this.plan(job, input.revision);
      return this.submitRuntime(job, saved, input.revision);
    } else if (action === 'update') {
      expect(input.strategy === undefined || ['prewarm', 'direct'].includes(input.strategy), 'Unknown update strategy');
      const next = { ...spec, version: input.version, settings: input.settings ?? spec.settings };
      if (spec.videoIPath) {
        // Keep the staged CA unless the manager designates a replacement for this endpoint.
        next.videoIPath = await withSiteTrust(spec.videoIPath);
      }
      if (isDeepStrictEqual(next, spec)) {
        const release = spec.version.startsWith('0.0.0-local.')
          ? await this.store.load(spec.driverId, spec.version, { resolveSoftwareVersion: true }) : undefined;
        const name = jobDisplayName(spec, this.label(nodeId), release?.record);
        if (!preview && job.Name === name) return { nodeId, revision: job.JobModifyIndex, unchanged: true };
        // Correct stale display metadata in place; the image and rollback spec are already correct.
        job.Name = name;
        if (preview) return this.plan(job, input.revision);
        return this.submitRuntime(job, saved, input.revision);
      }
      previous = spec;
      spec = next;
    } else if (action === 'rollback') {
      expect(previous, 'No previous deployment configuration', 409);
      [spec, previous] = [previous, spec];
    } else {
      expect(false, 'Unknown deployment action', 404);
    }
    const prewarm = action === 'update' && start && spec.version !== previous?.version && input.strategy !== 'direct';
    return this.submit(spec, previous, start, migrated, input.revision, preview, job.Meta.stage_request, job.Meta.registration_index,
      { prewarmSource: prewarm ? job : undefined, currentJob: job, replicasStopped: input.replicasStopped });
  }

  async submitRuntime(job, saved, revision, releasePin = false) {
    const next = saved && { ...saved.device, running: running(job), operation: releasePin ? saved.device.operation : randomUUID() };
    if (next && !handoff(job)) delete next.handoff;
    const pending = saved && await this.beginSubmission(job, saved, next, saved.label);
    const result = await this.nomad.submit(job, revision, undefined, {
      preserveAllocation: releasePin, noPreemption: Boolean(handoff(job))
    });
    if (pending) await this.journal.save(this.confirmed(pending, result.revision));
    return { nodeId: metadata(job).spec.nodeId, ...result, ...(saved && { deviceRevision: saved.deviceRevision + 1 }) };
  }
}
