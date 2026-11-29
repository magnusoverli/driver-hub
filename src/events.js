import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { uuidPattern } from './request-key.js';

export const eventActions = ['stage', 'start', 'stop', 'restart', 'update', 'rollback', 'rename', 'delete', 'recreate', 'secret'];
export const eventOutcomes = ['succeeded', 'failed', 'uncertain'];
// What became of a change Nomad accepted. Only final results are saved; until then an event
// with a revision is reported as pending.
export const resultStates = ['applied', 'failed', 'superseded'];
// Changes whose effect Hub can verify in Nomad: they submit a job version that runs or stops.
export const verifiedActions = ['stage', 'start', 'stop', 'restart', 'update', 'rollback', 'recreate'];
const actorKinds = ['operator', 'token', 'admin-token', 'local'];
const limit = 1000;

const detailPattern = /^[A-Za-z0-9][\w .:-]{0,99}$/;

function validResult(result) {
  return result && resultStates.includes(result.state) && !Number.isNaN(Date.parse(result.at)) &&
    (result.detail === undefined || detailPattern.test(result.detail));
}

function valid(event) {
  return event && uuidPattern.test(event.id) && !Number.isNaN(Date.parse(event.at)) &&
    eventActions.includes(event.action) && eventOutcomes.includes(event.outcome) &&
    uuidPattern.test(event.nodeId) && actorKinds.includes(event.actor?.kind) &&
    (event.actor.name === null || typeof event.actor.name === 'string') &&
    (event.revision === undefined || (Number.isSafeInteger(event.revision) && event.revision > 0)) &&
    (event.result === undefined || validResult(event.result));
}

// Who changed which device, how, and with what result. An audit trail for operators, not a
// source of truth: Nomad stays authoritative for what runs. Settings and secrets are never kept.
export class DeploymentEvents {
  static async open(directory) {
    const events = new DeploymentEvents();
    events.directory = directory;
    events.path = join(directory, 'events.json');
    events.entries = [];
    events.pending = Promise.resolve();
    let data;
    try { data = await readFile(events.path, 'utf8'); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return events;
    }
    const store = JSON.parse(data);
    if (store.version !== 1 || !Array.isArray(store.events) || !store.events.every(valid))
      throw new Error('Invalid deployment event store');
    events.entries = store.events;
    return events;
  }

  // Newest first. `nodeId` limits the list to one device.
  list({ nodeId, max = 200 } = {}) {
    const selected = nodeId ? this.entries.filter(event => event.nodeId === nodeId) : this.entries;
    return selected.slice(-max).reverse();
  }

  record({ action, nodeId, actor, outcome, label = null, driverId, version, code, revision }) {
    const event = { id: randomUUID(), at: new Date().toISOString(), action, nodeId, outcome,
      actor: { kind: actor.kind, name: actor.name ?? null }, label: label ?? null,
      ...(driverId && { driverId }), ...(version && { version }), ...(code && { code }),
      ...(outcome === 'succeeded' && verifiedActions.includes(action) && Number.isSafeInteger(revision) && { revision }) };
    if (!valid(event)) return Promise.resolve(null);
    return this.queue(entries => [...entries, event]).then(() => event);
  }

  // Changes still waiting for their result: accepted, with the job revision they created.
  unsettled() {
    return this.entries.filter(event => event.revision !== undefined && !event.result);
  }

  // Saves final results, as { [event id]: { state, detail? } }. Unknown ids are ignored.
  settle(results) {
    const at = new Date().toISOString();
    return this.queue(entries => entries.map(event => {
      const result = results[event.id];
      if (!result || event.result) return event;
      const settled = { ...event, result: { state: result.state, at, ...(result.detail && { detail: result.detail }) } };
      return valid(settled) ? settled : event;
    }));
  }

  queue(change) {
    const run = this.pending.then(() => this.save(change(this.entries)));
    this.pending = run.catch(() => {});
    return run;
  }

  async save(next) {
    const entries = next.slice(-limit);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const tmp = join(this.directory, `${randomUUID()}.tmp`);
    try {
      await writeFile(tmp, JSON.stringify({ version: 1, events: entries }), { mode: 0o600, flag: 'wx' });
      await rename(tmp, this.path);
      this.entries = entries;
    } finally { await rm(tmp, { force: true }); }
    return entries;
  }
}
