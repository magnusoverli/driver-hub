import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { uuidPattern } from './request-key.js';

export const eventActions = ['stage', 'start', 'stop', 'restart', 'update', 'rollback', 'rename', 'delete', 'recreate', 'secret'];
export const eventOutcomes = ['succeeded', 'failed', 'uncertain'];
const actorKinds = ['operator', 'token', 'admin-token', 'local'];
const limit = 1000;

function valid(event) {
  return event && uuidPattern.test(event.id) && !Number.isNaN(Date.parse(event.at)) &&
    eventActions.includes(event.action) && eventOutcomes.includes(event.outcome) &&
    uuidPattern.test(event.nodeId) && actorKinds.includes(event.actor?.kind) &&
    (event.actor.name === null || typeof event.actor.name === 'string');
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

  record({ action, nodeId, actor, outcome, label = null, driverId, version, code }) {
    const event = { id: randomUUID(), at: new Date().toISOString(), action, nodeId, outcome,
      actor: { kind: actor.kind, name: actor.name ?? null }, label: label ?? null,
      ...(driverId && { driverId }), ...(version && { version }), ...(code && { code }) };
    if (!valid(event)) return Promise.resolve(null);
    const run = this.pending.then(() => this.save(event));
    this.pending = run.catch(() => {});
    return run;
  }

  async save(event) {
    const entries = [...this.entries, event].slice(-limit);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const tmp = join(this.directory, `${randomUUID()}.tmp`);
    try {
      await writeFile(tmp, JSON.stringify({ version: 1, events: entries }), { mode: 0o600, flag: 'wx' });
      await rename(tmp, this.path);
      this.entries = entries;
    } finally { await rm(tmp, { force: true }); }
    return event;
  }
}
