import { request } from 'node:https';
import { withSiteTrust } from './videoipath-trust.js';
import { uuidPattern } from './request-key.js';

const identityKey = 'com.nevion.spec23.node_id';
const dataPath = '/rest/v2/data/';
const driverConfig = 'config/devman/driverConfig/';
const configuredDrivers = `${driverConfig}*%20where%20config.driver.name='spec23'/config/customSettings/${identityKey}`;
// Same field projection as the VideoIPath Inventory summary. Never request a device's complete config.
const deviceStatus = 'status/devices/*/state,stateName,connectivity,alarms,config/desc/label/**';
const inspectNodes = 'status/collector/inspect/nodeStatus/*/';
const topologyDevices = "config/network/nGraphElements/*%20where%20type='baseDevice'/_id,type,isVirtual,maps/**";
const rolePath = 'config/security/users/roles/device_access/permissions/byResourceType/device/verbs/*';
const refreshMs = 10_000;
const expiryMs = 30_000;

class ObservationError extends Error {}
function requireEvidence(condition, reason = 'invalid_response') {
  if (!condition) throw new ObservationError(reason);
}

function inventoryRows(data) {
  const collection = data?.config?.devman?.driverConfig;
  requireEvidence(Array.isArray(collection?._items) && Object.keys(collection).length === 1);
  return collection._items;
}

export function approvalResult(approval, reason, observedAt, endpoint) {
  return { approval, approvalEvidence: { reason, ...(observedAt && { observedAt }), ...(endpoint && { endpoint }) } };
}

// Only the login POST and the fixed, read-only requests below use this transport.
// Node HTTPS does not follow redirects. Never include a response body in an error.
function exchange(url, { headers, body, ca, signal }) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: body ? 'POST' : 'GET', headers, ca, signal,
      rejectUnauthorized: true, agent: false }, res => {
      let size = 0;
      const chunks = [];
      res.on('error', reject);
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) req.destroy(new ObservationError('response_too_large'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          requireEvidence(res.statusCode !== 401, 'authentication_failed');
          requireEvidence(res.statusCode !== 403, 'insufficient_visibility');
          requireEvidence(res.statusCode === 200, 'inventory_unavailable');
          resolve({ json: JSON.parse(Buffer.concat(chunks).toString()), cookies: res.headers['set-cookie'] ?? [] });
        } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

export class InventoryReader {
  constructor(site, send = exchange, now = Date.now) {
    Object.assign(this, { site, send, now });
  }

  async observe(profile, nodeId) {
    const current = this.site.state.videoipath;
    const unknown = reason => approvalResult('unknown', reason);
    if (!current?.reader) {
      this.context = null;
      return unknown('reader_not_configured');
    }
    if (!profile || profile.url !== current.url) return unknown('target_mismatch');
    if (!profile.url.startsWith('wss://')) return unknown('https_required');
    const { failure, snapshot, endpoint } = await this.read(current);
    if (failure) return unknown(failure);
    const { deviceIds, statuses, sync, placement, reachability, reason, time } = snapshot;
    const observedAt = new Date(time).toISOString();
    if (reason) return approvalResult('unknown', reason, observedAt, endpoint);
    if (this.now() < time || this.now() - time >= expiryMs) return approvalResult('unknown', 'stale_observation', observedAt, endpoint);
    if (!deviceIds.has(nodeId)) return approvalResult('not-added', 'no_inventory_match', observedAt, endpoint);
    const id = deviceIds.get(nodeId);
    if (id === null) return approvalResult('unknown', 'duplicate_match', observedAt, endpoint);
    const result = approvalResult('verified', 'inventory_match', observedAt, endpoint);
    result.approvalEvidence.device = { id, ...statuses?.get(id), ...sync?.get(id), ...placement?.get(id), ...reachability?.get(id) };
    const maps = { reachability, sync, placement, deviceStatus: statuses };
    result.approvalEvidence.sources = Object.fromEntries(Object.entries(snapshot.sources).map(([name, source]) => {
      if (maps[name]?.get(id)) return [name, { lastReadAt: source.lastReadAt }];
      return [name, { ...source, reason: source.reason === 'incomplete_coverage' || !source.reason
        ? 'no_device_report' : source.reason }];
    }));
    return result;
  }

  /**
   * Whether the reader itself can read VideoIPath. Its failures are shared by every device, so
   * every view reports the reader from here rather than inferring it from one device's result.
   */
  async status({ fresh = false } = {}) {
    const current = this.site.state.videoipath;
    if (!current?.reader || !current.url) return undefined;
    if (!current.url.startsWith('wss://')) return { state: 'failing', reason: 'https_required' };
    const { failure, snapshot } = await this.read(current, fresh);
    if (failure === 'site_changed') return { state: 'unknown' };
    const reason = failure ?? snapshot.reason;
    const sources = snapshot?.sources;
    const partial = sources && Object.values(sources).some(s => s.reason);
    return { state: reason ? 'failing' : partial ? 'partial' : 'reading', ...(reason && { reason }),
      ...(sources && { sources }),
      ...(snapshot && { observedAt: new Date(snapshot.time).toISOString() }) };
  }

  /**
   * The current snapshot, refreshed at most every few seconds and shared by every caller.
   * A fresh read starts a new refresh unless one is already running, which it then awaits.
   */
  async read(current, fresh = false) {
    try {
      const { caBundle: ca } = await withSiteTrust({ url: current.url });
      if (this.site.state.videoipath?.reader !== current.reader) return { failure: 'site_changed' };
      let ctx = this.context;
      if (!ctx || ctx.reader !== current.reader || ctx.url !== current.url || ctx.ca !== ca) {
        ctx = this.context = { reader: current.reader, url: current.url, ca,
          origin: `https://${new URL(current.url).host}` };
      }
      if (fresh || !ctx.snapshot || this.now() < ctx.snapshot.time || this.now() - ctx.snapshot.time >= refreshMs) {
        ctx.pending ??= this.refresh(ctx).then(snapshot => { ctx.snapshot = snapshot; }).finally(() => { ctx.pending = null; });
        await ctx.pending;
      }
      if (ctx !== this.context || ctx.reader !== this.site.state.videoipath?.reader) return { failure: 'site_changed' };
      return { snapshot: ctx.snapshot, endpoint: ctx.origin };
    } catch { return { failure: 'trust_unavailable' }; }
  }

  async refresh(ctx) {
    const signal = AbortSignal.timeout(4500);
    const send = (path, options) => this.send(new URL(path, ctx.origin), { ca: ctx.ca, signal, ...options });
    const { username, password } = ctx.reader;
    try {
      if (!ctx.cookie) {
        const res = await send('/api/_session', { headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ name: username, password }).toString() });
        requireEvidence(res.json.ok === true, 'authentication_failed');
        const pairs = res.cookies.map(c => c.split(';', 1)[0]);
        requireEvidence(pairs.some(p => /^VipathSession=.+/.test(p)), 'authentication_failed');
        ctx.cookie = pairs.join('; ');
        ctx.xsrf = pairs.find(p => p.startsWith('XSRF-TOKEN='))?.slice(11);
      }
      const read = async (path, options = {}) => {
        const { json } = await send(path, { ...options, headers: { cookie: ctx.cookie, ...options.headers } });
        if (path.startsWith(dataPath)) {
          requireEvidence(json.header?.auth === true && json.header?.user === username, 'authentication_failed');
          requireEvidence(json.header.code === 'OK' && Array.isArray(json.header.errorDetails) && !json.header.errorDetails.length);
          requireEvidence(Array.isArray(json.header.msg) && !json.header.msg.length && !json.header.partial && !json.partial);
        }
        requireEvidence(json.header?.ok === true && Array.isArray(json.header.errorCodes) && !json.header.errorCodes.length);
        return json.data;
      };
      const { user } = await read('/api/getCurrentUser', { body: JSON.stringify({ header: { id: 1 }, data: {} }),
        headers: { 'content-type': 'application/json', 'X-XSRF-TOKEN': ctx.xsrf ?? '' } });
      requireEvidence(user?.name === username, 'insufficient_visibility');
      if (user.isAdmin !== true) {
        const global = user.permissions?.type === 'adhoc' && user.permissions.permissions?.global;
        const direct = global?.direct?.byResourceType?.device?.verbs;
        if (!Array.isArray(direct) || !direct.includes('read')) {
          requireEvidence(Array.isArray(global?.roleIds) && global.roleIds.includes('device_access'), 'insufficient_visibility');
          const result = await read(`${dataPath}${rolePath}`);
          const roles = result?.config?.security?.users?.roles?._items;
          const verbs = roles?.[0]?.permissions?.byResourceType?.device?.verbs;
          requireEvidence(roles?.length === 1 && roles[0]._id === 'device_access' &&
            Array.isArray(verbs) && verbs.includes('read'), 'insufficient_visibility');
        }
      }
      // A missing field can drop a record from a projection. Reconcile both sets
      // of keys and revisions before interpreting an empty result as absence.
      const [names, identities] = await Promise.all([
        read(`${dataPath}${driverConfig}*/config/driver/name`), read(`${dataPath}${configuredDrivers}`)
      ]);
      const expected = new Map(), seen = new Set();
      for (const row of inventoryRows(names)) {
        requireEvidence(typeof row?._id === 'string' && row._id.length && !seen.has(row._id) &&
          typeof row._rev === 'string' && row._rev.length && typeof row.config?.driver?.name === 'string' && row.config.driver.name.length);
        seen.add(row._id);
        if (row.config.driver.name === 'spec23') expected.set(row._id, row._rev);
      }
      const deviceIds = new Map();
      for (const row of inventoryRows(identities)) {
        const id = row?.config?.customSettings?.[identityKey];
        requireEvidence(expected.has(row?._id) && expected.get(row._id) === row._rev &&
          typeof id === 'string' && uuidPattern.test(id));
        expected.delete(row._id);
        deviceIds.set(id, deviceIds.has(id) ? null : row._id);
      }
      requireEvidence(!expected.size);
      const time = this.now();
      const ids = new Set([...deviceIds.values()].filter(id => id !== null));
      let statuses, sync, placement, reachability;
      const sources = {};
      if (ids.size) {
        const readSource = async (name, fn) => {
          try {
            const value = await fn();
            const missing = [...ids].some(id => !value.get(id));
            sources[name] = { lastReadAt: new Date(this.now()).toISOString(),
              ...(missing && { reason: 'incomplete_coverage' }) };
            return value;
          } catch (error) {
            sources[name] = { lastReadAt: ctx.lastReads?.[name], reason: error instanceof ObservationError
              ? error.message : signal.aborted ? 'timeout' : 'inventory_unavailable' };
          }
        };
        // An optional field may suppress a row in a projection. Read Inspect's sync
        // state independently of reachability, and never infer absence from either.
        const inspect = async (field, valid) => {
          const data = await read(`${dataPath}${inspectNodes}deviceId,${field}/**`);
          const rows = data?.status?.collector?.inspect?.nodeStatus?._items;
          requireEvidence(Array.isArray(rows));
          const matched = new Map();
          for (const row of rows) {
            if (!ids.has(row?.deviceId)) continue;
            const usable = !matched.has(row.deviceId) && valid(row[field]);
            matched.set(row.deviceId, usable ? { [field]: row[field] } : null);
          }
          return matched;
        };
        const readPlacement = async () => {
          const rows = (await read(`${dataPath}${topologyDevices}`))?.config?.network?.nGraphElements?._items;
          requireEvidence(Array.isArray(rows));
          const matched = new Map();
          for (const row of rows) {
            if (row?.type !== 'baseDevice' || row.isVirtual !== false || !ids.has(row._id)) continue;
            // Integrated devices can already have a baseDevice before they are placed on the map.
            const maps = Array.isArray(row.maps) ? row.maps : row.maps?._items;
            if (Array.isArray(maps)) {
              matched.set(row._id, { inTopology: maps.some(map => map?.cType === 'Topology' && map.visible === true) });
            }
          }
          return matched;
        };
        const readStatuses = async () => {
          const data = await read(`${dataPath}${deviceStatus}`);
          const rows = data?.status?.devices?._items;
          requireEvidence(Array.isArray(rows));
          const matched = new Map();
          for (const row of rows) {
            if (!ids.has(row?._id) || typeof row._id !== 'string') continue;
            requireEvidence(!matched.has(row._id));
            matched.set(row._id, {
              label: typeof row.config?.desc?.label === 'string' ? row.config.desc.label : undefined,
              stateName: typeof row.stateName === 'string' ? row.stateName : undefined,
              state: row.state, connectivity: row.connectivity, alarms: row.alarms
            });
          }
          return matched;
        };
        [sync, reachability, placement, statuses] = await Promise.all([
          readSource('sync', () => inspect('syncSeverity', value => [0, 1, 2, 3].includes(value))),
          readSource('reachability', () => inspect('reachable', value => typeof value === 'boolean')),
          readSource('placement', readPlacement), readSource('deviceStatus', readStatuses)
        ]);
        // A device may be removed and its key reused while these separate reads run.
        let after;
        try { after = inventoryRows(await read(`${dataPath}${configuredDrivers}`)); }
        catch {
          // The initial identity snapshot still stands; don't attach status from an unconfirmed join.
          for (const name of Object.keys(sources))
            sources[name] = { reason: sources[name].reason ?? 'identity_recheck_failed', lastReadAt: ctx.lastReads?.[name] };
          return { deviceIds, time, sources };
        }
        const revisions = new Map(inventoryRows(identities).map(row => [row._id, row._rev]));
        for (const row of after) {
          requireEvidence(revisions.has(row._id) && revisions.get(row._id) === row._rev, 'site_changed');
          revisions.delete(row._id);
        }
        requireEvidence(!revisions.size, 'site_changed');
        ctx.lastReads = Object.fromEntries(Object.entries(sources).map(([name, s]) => [name, s.lastReadAt]));
      }
      return { deviceIds, statuses, sync, placement, reachability, time, sources };
    } catch (error) {
      ctx.cookie = ctx.xsrf = undefined;
      const reason = error instanceof ObservationError ? error.message :
        signal.aborted ? 'timeout' : error instanceof SyntaxError ? 'invalid_response' : 'inventory_unavailable';
      return { reason, time: this.now() };
    }
  }
}
