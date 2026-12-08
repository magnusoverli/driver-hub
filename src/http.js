import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { isObject, validateSettings } from './settings.js';
import { RequestError, expect } from './errors.js';
import { publicError } from './public-error.js';
import { apiContract } from './openapi.js';
import { deployForm } from './deployment-inputs.js';
import { browserWrite } from './operator-sessions.js';
import { removeRelease } from './retention.js';
import { nomadTiming, observationDeadline } from './nomad.js';
import { setupDownloadHost } from './image-distribution.js';
import { checkVideoIPathEndpoint } from './videoipath-reachability.js';
import { withSiteTrust } from './videoipath-trust.js';
import { uuidPattern } from './request-key.js';

async function readSettings(request, limit = 64 * 1024) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, 'Expected application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413, 'Settings exceed size limit');
    chunks.push(chunk);
  }
  let settings;
  try {
    settings = JSON.parse(Buffer.concat(chunks));
  } catch {
    throw new RequestError(400, 'Malformed JSON');
  }
  if (!isObject(settings)) throw new RequestError(400, 'Expected a settings object');
  return settings;
}

class Accepted {
  constructor(operation) { this.operation = operation; }
}

class Imported {
  constructor(result) { Object.assign(this, result); }
}

async function acquire(request, operations, kind, input, run) {
  if (!request.headers.prefer?.split(',').some(value => value.trim() === 'respond-async')) return run();
  expect(operations, 'Background operations are not configured', 503);
  return new Accepted(await operations.start(kind, input, request.headers['idempotency-key'], run));
}

// Deletions carry the revision the client reviewed, so a concurrent change is not overwritten.
function revisionParam(searchParams) {
  const value = searchParams.get('revision');
  expect([...searchParams.keys()].every(key => key === 'revision') && searchParams.getAll('revision').length === 1 &&
    /^\d{1,15}$/.test(value), 'Supply the current revision as ?revision=', 400);
  return Number(value);
}

function preview(searchParams) {
  const value = searchParams.get('dryRun');
  expect([...searchParams.keys()].every(key => key === 'dryRun') && searchParams.getAll('dryRun').length <= 1,
    'Unsupported deployment query');
  expect(value === null || value === 'true' || value === 'false', 'dryRun must be true or false');
  return value === 'true';
}

function eventsQuery(searchParams) {
  expect([...searchParams.keys()].every(key => ['nodeId', 'limit'].includes(key)), 'Unsupported events query');
  const nodeId = searchParams.get('nodeId') ?? undefined, limit = searchParams.get('limit');
  expect(nodeId === undefined || uuidPattern.test(nodeId), 'nodeId must be a lowercase UUID');
  expect(limit === null || /^\d{1,3}$/.test(limit) && Number(limit) >= 1, 'limit must be 1 to 999');
  return { nodeId, max: limit === null ? 200 : Number(limit) };
}

// How many open changes one read checks, and how long a change may take before it counts as failed.
const SETTLE_BATCH = 20;
const SETTLE_DEADLINE_MS = 30 * 60_000;

// Checks changes Nomad accepted against what it now runs, and saves the ones that settled. Runs
// when someone reads the events; a change Nomad cannot answer for yet is checked on a later read.
export async function settleEvents(events, deployments, now = Date.now()) {
  if (!events || !deployments?.nomad?.address) return;
  const open = events.unsettled().slice(-SETTLE_BATCH);
  const results = {};
  await Promise.all(open.map(async event => {
    try {
      const manager = deployments.forDevice ? deployments.forDevice(event.nodeId) : deployments;
      const result = await manager.verify(event);
      if (result) results[event.id] = result;
      else if (now - Date.parse(event.at) > SETTLE_DEADLINE_MS) results[event.id] = { state: 'failed', detail: 'timeout' };
    } catch { /* Nomad did not answer; the next read tries again. */ }
  }));
  if (Object.keys(results).length) await events.settle(results);
}

// An accepted change without a saved result is still pending.
function eventView(event) {
  return event.revision !== undefined && !event.result ? { ...event, result: { state: 'pending' } } : event;
}

// Records a lifecycle change in the audit trail. Recording never changes the response.
async function audit(request, events, entry, run) {
  const record = async (outcome, result, code) => {
    const nodeId = entry.nodeId ?? result?.nodeId;
    try {
      await events?.record({ ...entry, nodeId, outcome, actor: request.actor ?? { kind: 'local' }, code,
        revision: result?.revision });
    }
    catch (error) { console.error('Driver Hub could not record a deployment event:', error?.code ?? error?.name ?? 'unknown'); }
  };
  let result;
  try {
    result = await run();
  } catch (error) {
    const { code } = publicError(error);
    await record(code === 'nomad_write_unconfirmed' ? 'uncertain' : 'failed', null, code);
    throw error;
  }
  if (!result?.replayed && !result?.unchanged) await record('succeeded', result);
  return result;
}

// A status read answers within a few seconds, so an unreachable service shows as unreachable
// instead of its last good state staying on screen while each request waits out its timeout.
const STATUS_BUDGET_MS = 5000;
const statusRead = fn => observationDeadline.run(AbortSignal.timeout(STATUS_BUDGET_MS), fn);

async function route(request, catalog, store, services, access, coordinator) {
  const { builds, operations, site, localUsers, imports, images, apiTokens, events } = services;
  const { pathname, searchParams } = new URL(request.url, 'http://localhost');
  const deployment = /^\/api\/v1\/deployments\/([^/]+)(?:\/(start|stop|restart|update|rollback|evaluations|history|label|rollout|recreate|secret|logs))?$/.exec(pathname);
  const forRoute = manager => deployment && uuidPattern.test(deployment[1]) && manager?.forDevice
    ? manager.forDevice(deployment[1]) : manager;
  const deployments = forRoute(services.deployments);
  // A change may add, use or drop an image, so the copies on the Nomad clients are updated after it.
  const write = (fn, keys) => coordinator.write(() => fn(forRoute(services.deployments)), keys)
    .finally(() => { services.distribution?.trigger(); });
  if (pathname === '/api/v1/hub-updates' || pathname.startsWith('/api/v1/hub-updates/')) {
    expect(access === 'admin', 'Updates require administrator access', 403, 'admin_required');
    const updates = services.updates, user = request.operator?.username ?? 'api-admin';
    expect(updates, 'Updates unavailable', 503);
    if (request.method === 'GET' && pathname.endsWith('/hub-updates')) return updates.status(user);
    expect(request.method === 'POST', 'Expected POST', 405);
    if (pathname.endsWith('/check')) return updates.status(user, true);
    if (pathname.endsWith('/enable')) {
      await updates.enable();
      return updates.status(user);
    }
    const { version } = await readSettings(request);
    if (pathname.endsWith('/ignore')) await updates.ignore(user, version);
    else if (pathname.endsWith('/start')) await updates.start(version, operations);
    else throw new RequestError(404, 'Unknown update action');
    return { accepted: true };
  }
  const upload = /^\/api\/v1\/imports\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (upload) {
    expect(access === 'admin', 'Image imports require administrator access', 403, 'admin_required');
    expect(request.method === 'PUT', 'Expected PUT', 405);
    expect(imports, 'Image imports are unavailable', 503);
    let version;
    try { version = decodeURIComponent(upload[2]); } catch { throw new RequestError(400, 'Malformed release version'); }
    return new Imported(await imports.upload(request, upload[1], version));
  }
  const usersPath = /^\/api\/v1\/users(?:\/([^/]+))?$/.exec(pathname);
  if (usersPath) {
    expect(access === 'admin', 'Account management requires administrator access', 403, 'admin_required');
    expect(localUsers, 'Local accounts are not configured', 503);
    if (!usersPath[1] && request.method === 'GET') return { users: localUsers.list() };
    if (usersPath[1] && request.method === 'DELETE') {
      expect(request.operator?.username !== usersPath[1].toLowerCase(),
        'Sign in as another administrator to delete your own account', 409, 'own_account');
      return localUsers.remove(usersPath[1]);
    }
    expect(request.method === (usersPath[1] ? 'PATCH' : 'POST'), 'Invalid account request method', 405);
    const input = await readSettings(request);
    return usersPath[1] ? localUsers.update(usersPath[1], input) : localUsers.create(input);
  }
  const tokenPath = /^\/api\/v1\/site\/videoipath\/tokens\/([0-9a-f]{64})$/.exec(pathname);
  if (tokenPath) {
    expect(access === 'admin', 'Site configuration requires administrator access', 403, 'admin_required');
    expect(site, 'Site configuration is unavailable', 503);
    expect(request.method === 'DELETE', 'Expected DELETE', 405);
    return write(current => site.removeToken(tokenPath[1], revisionParam(searchParams), async nodeId => {
      if ([...site.journal.records.values()].some(r => r.nodeId === nodeId)) return false;
      expect(current?.nomad.address, 'Hub cannot check whether the device still exists without Nomad', 409,
        'deployment_unknown');
      return !await current.nomad.get(`driverhub-${nodeId}`);
    }));
  }
  if (pathname === '/api/v1/site/environment') {
    expect(access === 'admin', 'Site configuration requires administrator access', 403, 'admin_required');
    expect(request.method === 'GET', 'Expected GET', 405);
    return { settings: services.environment ?? [] };
  }
  if (pathname === '/api/v1/site/videoipath/check') {
    expect(access === 'admin', 'Site configuration requires administrator access', 403, 'admin_required');
    expect(request.method === 'POST', 'Expected POST', 405);
    const target = site?.state.videoipath;
    expect(target?.url, 'Configure the VideoIPath target first', 409);
    // An administrator asking again gets a new probe, not the answer shared with the pollers.
    return coordinator.endpointCheck(target, searchParams.get('fresh') === 'true');
  }
  const sitePath = /^\/api\/v1\/site(?:\/(nomad|videoipath|deployment|manager))?$/.exec(pathname);
  if (sitePath) {
    expect(access === 'admin', 'Site configuration requires administrator access', 403, 'admin_required');
    expect(site, 'Site configuration is unavailable', 503);
    expect(request.method === (sitePath[1] ? 'PUT' : 'GET'), 'Invalid site request method', 405);
    if (!sitePath[1]) return site.describe();
    const input = await readSettings(request);
    const setupHost = sitePath[1] === 'nomad' ? setupDownloadHost(request.headers.host, true) : null;
    return write(async () => {
      const configured = await site.configure(sitePath[1], input, undefined, setupHost);
      if (sitePath[1] === 'nomad' && !input.saveOnly) await services.deployments?.restoreRecords();
      return configured;
    });
  }
  const apiTokenPath = /^\/api\/v1\/api-tokens(?:\/([0-9a-f]{32}))?$/.exec(pathname);
  if (apiTokenPath || pathname.startsWith('/api/v1/api-tokens/')) {
    expect(access === 'admin', 'API tokens require administrator access', 403, 'admin_required');
    expect(apiTokens, 'API tokens are unavailable', 503);
    expect(apiTokenPath, 'Unknown API token', 404);
    if (apiTokenPath[1]) {
      expect(request.method === 'DELETE', 'Expected DELETE', 405);
      return apiTokens.remove(apiTokenPath[1]);
    }
    if (request.method === 'GET') return { tokens: apiTokens.list() };
    expect(request.method === 'POST', 'Expected GET or POST', 405);
    return apiTokens.create(await readSettings(request), request.operator?.username ?? null);
  }
  if (pathname === '/api/v1/openapi.json') {
    expect(request.method === 'GET', 'Expected GET', 405);
    return apiContract;
  }
  if (pathname === '/api/v1/capabilities') {
    expect(request.method === 'GET', 'Expected GET', 405);
    return { apiVersion: 'v1', access, buildsEnabled: Boolean(builds), asyncAcquisition: Boolean(operations),
      siteSetupEnabled: Boolean(site), videoIPathConfigured: Boolean(site?.state.videoipath),
      nomadConfigured: Boolean(deployments?.nomad.address),
      sharedWriters: Boolean(deployments?.sharedWriters) };
  }
  if (pathname === '/api/v1/integrations/images') {
    expect(request.method === 'GET', 'Expected GET', 405);
    return coordinator.read('images', () => statusRead(() => services.distribution?.status()) ??
      Promise.resolve({ state: 'not_configured', running: 0, upToDate: 0, images: 0, source: null, problems: [] }));
  }
  if (pathname === '/api/v1/integrations/videoipath') {
    expect(request.method === 'GET', 'Expected GET', 405);
    const target = site?.state.videoipath;
    if (!target?.url) return { state: 'not_configured', readerConfigured: false };
    const fresh = access === 'admin' && searchParams.get('fresh') === 'true';
    const [check, reader] = await Promise.all([coordinator.endpointCheck(target, fresh), services.inventory?.status({ fresh })]);
    if (site.state.videoipath !== target) return { state: 'unverified', readerConfigured: Boolean(site.state.videoipath?.reader) };
    return { state: check.state, httpStatus: check.httpStatus, observedAt: check.observedAt,
      asOf: new Date().toISOString(), readerConfigured: Boolean(target.reader), ...(reader && { reader }) };
  }
  if (pathname === '/api/v1/integrations/nomad/clients') {
    expect(request.method === 'GET', 'Expected GET', 405);
    if (!deployments?.nomad.address) return { clients: [] };
    return coordinator.read('clients', () => statusRead(() => deployments.clients()));
  }
  if (pathname === '/api/v1/integrations/nomad') {
    expect(request.method === 'GET', 'Expected GET', 405);
    return deployments ? coordinator.read('connection', () => statusRead(() => deployments.nomad.connection())) : { state: 'not_configured', namespace: 'default' };
  }
  const operation = /^\/api\/v1\/operations(?:\/([^/]+))?$/.exec(pathname);
  if (operation) {
    expect(request.method === 'GET', 'Expected GET', 405);
    expect(operations, 'Background operations are not configured', 503);
    return operation[1] ? operations.get(operation[1]) : { operations: await operations.list() };
  }
  if (pathname === '/api/v1/retained') {
    expect(request.method === 'GET', 'Expected GET', 405);
    return { releases: await store.list() };
  }
  if (pathname === '/api/v1/builds') {
    expect(request.method === 'POST', 'Expected POST', 405);
    expect(builds, 'Source builds are disabled', 503);
    const input = await readSettings(request, 12 * 1024 * 1024 + 64 * 1024);
    return acquire(request, operations, 'build', input, reportPhase => builds.create(input, reportPhase));
  }
  if (pathname === '/api/v1/updates') {
    expect(request.method === 'GET', 'Expected GET', 405);
    expect(deployments, 'Deployments are not configured', 503);
    return { updates: await catalog.updates(await deployments.list(), store) };
  }
  if (pathname === '/api/v1/deployments/directory') {
    expect(request.method === 'GET', 'Expected GET', 405);
    expect(deployments, 'Deployments are not configured', 503);
    return { devices: await coordinator.read('directory', async () =>
      (await deployments.list()).map(row => ({ nodeId: row.nodeId, driverId: row.driverId, version: row.version,
        label: Object.hasOwn(row, 'label') ? row.label : deployments.label(row.nodeId) }))) };
  }
  if (pathname === '/api/v1/events') {
    expect(request.method === 'GET', 'Expected GET', 405);
    const query = eventsQuery(searchParams);
    if (events) await coordinator.read('settle-events', () => settleEvents(events, deployments).then(() => []));
    return { events: events ? events.list(query).map(eventView) : [] };
  }
  if (pathname === '/api/v1/deployments') {
    expect(deployments, 'Deployments are not configured', 503);
    if (request.method === 'GET') return {
      deployments: await coordinator.read('overview', () => deployments.overview()), asOf: new Date().toISOString()
    };
    expect(request.method === 'POST', 'Expected GET or POST', 405);
    const input = await readSettings(request), dry = preview(searchParams);
    const stage = current => current.stage(input, dry, request.headers['idempotency-key']);
    if (dry) return stage(deployments);
    const key = request.headers['idempotency-key'];
    return audit(request, events, { action: 'stage', nodeId: input.nodeId ?? (uuidPattern.test(key ?? '') ? key : undefined),
      label: typeof input.label === 'string' ? input.label.trim() : null, driverId: input.driverId, version: input.version },
    () => write(stage));
  }
  if (deployment) {
    expect(deployments, 'Deployments are not configured', 503);
    const [, nodeId, action] = deployment;
    if (action === 'logs') {
      expect(access === 'admin', 'Driver logs require administrator access', 403, 'admin_required');
      expect(request.method === 'GET', 'Expected GET', 405);
      return deployments.logs(nodeId, searchParams.get('allocationId'), searchParams.get('stream'));
    }
    if (action === 'secret') {
      expect(request.method === 'PUT', 'Expected PUT', 405);
      const input = await readSettings(request);
      return audit(request, events, { action, nodeId }, () => write(current => current.supplySecret(nodeId, input)));
    }
    if (action === 'recreate') {
      expect(request.method === 'POST', 'Expected POST', 405);
      const { deviceRevision } = await readSettings(request);
      if (preview(searchParams)) return deployments.recreate(nodeId, deviceRevision, true);
      return audit(request, events, { action, nodeId }, () => write(current => current.recreate(nodeId, deviceRevision)));
    }
    if (action === 'rollout') {
      expect(request.method === 'GET', 'Expected GET', 405);
      return { rollout: await deployments.rollout(nodeId) };
    }
    if (action === 'label') {
      expect(request.method === 'PUT', 'Expected PUT', 405);
      const { label } = await readSettings(request);
      return audit(request, events, { action: 'rename', nodeId, label: typeof label === 'string' ? label.trim() : null },
        () => write(current => current.relabel(nodeId, label)));
    }
    if (action === 'history') {
      expect(request.method === 'GET', 'Expected GET', 405);
      return { history: await deployments.history(nodeId) };
    }
    if (action === 'evaluations') {
      expect(request.method === 'GET', 'Expected GET', 405);
      return { evaluations: await deployments.evaluations(nodeId) };
    }
    const label = uuidPattern.test(nodeId) ? deployments.label(nodeId) : null;
    if (!action && request.method === 'DELETE') {
      const revision = revisionParam(searchParams);
      return audit(request, events, { action: 'delete', nodeId, label },
        () => write(current => current.remove(nodeId, revision)));
    }
    expect(request.method === (action ? 'POST' : 'GET'), 'Invalid deployment request method', 405);
    if (!action) return { ...await deployments.status(nodeId), asOf: new Date().toISOString() };
    const input = await readSettings(request), dry = preview(searchParams);
    const change = current => current.change(nodeId, action, input, dry);
    if (dry) return change(deployments);
    const keys = [`device:${nodeId}`];
    if (action === 'update' && input.strategy !== 'direct') keys.push('prewarm');
    return audit(request, events, { action, nodeId, label, ...(action === 'update' && typeof input.version === 'string' &&
      { version: input.version }) }, () => write(change, keys));
  }
  if (pathname === '/api/v1/releases') {
    if (request.method !== 'GET') throw new RequestError(405, 'Expected GET');
    return { releases: await catalog.list(searchParams.get('prerelease') === 'true', { named: true }) };
  }
  const match = /^\/api\/v1\/(releases|retained)\/([^/]+)\/([^/]+)(?:\/(validate|deploy-form))?$/.exec(pathname);
  if (!match) throw new RequestError(404, 'Unknown route');
  const [, collection, driverId, rawVersion, action] = match;
  let version;
  try {
    version = decodeURIComponent(rawVersion);
  } catch {
    throw new RequestError(400, 'Malformed release version');
  }
  if (collection === 'retained' && !action && request.method === 'DELETE') {
    expect(access === 'admin', 'Removing releases requires administrator access', 403, 'admin_required');
    return write(current => removeRelease({ store, images, deployments: current }, driverId, version));
  }
  if (collection === 'retained' && !action && request.method === 'PUT') {
    return acquire(request, operations, 'retain', { driverId, version }, async () => {
      const retained = await catalog.retain(driverId, version, store);
      if (!retained) throw new RequestError(404, 'Unknown upstream release');
      return retained;
    });
  }
  const method = action ? 'POST' : 'GET';
  if (request.method !== method) throw new RequestError(405, `Expected ${method}`);
  const input = action ? await readSettings(request) : null;
  const source = collection === 'retained' ? store : catalog;
  const release = await source.load(driverId, version, { resolveSoftwareVersion: !action });
  if (!release) throw new RequestError(404, 'Unknown driver release');
  if (action === 'deploy-form') return deployForm(release.configuration, input,
    input.inheritSite === false ? null : await withSiteTrust(deployments?.profile));
  return action === 'validate' ? validateSettings(release.configuration, input) : release;
}

// `token` is the emergency administrator token from the environment; `apiTokens` are the tokens
// administrators create in the web interface.
async function authorize(request, { token, apiTokens, sessions, localUsers }) {
  let access;
  if (request.headers.authorization !== undefined || (!sessions && token)) {
    const digest = value => createHash('sha256').update(value).digest();
    const provided = digest(request.headers.authorization ?? '');
    if (token && timingSafeEqual(provided, digest(`Bearer ${token}`))) {
      request.actor = { kind: 'admin-token', name: null };
      return 'admin';
    }
    const found = apiTokens?.find ? apiTokens.find(request.headers.authorization)
      : { name: null, role: apiTokens?.role(request.headers.authorization) };
    expect(found?.role, 'Authorization required', 401);
    access = found.role;
    request.actor = { kind: 'token', name: found.name };
  } else if (sessions) {
    // Kept for rules about the operator's own account, such as not deleting it.
    request.operator = await sessions.current(request);
    expect(!request.operator.mustChangePassword, 'Change the default password before using Driver Hub', 403,
      'password_change_required');
    access = request.operator.role;
    request.actor = { kind: 'operator', name: request.operator.username };
    if (request.method !== 'GET') browserWrite(request, sessions.plainHttp);
  } else {
    expect(!localUsers, 'Operator session authentication is required', 503);
    expect(/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(request.headers.host ?? ''),
      'Invalid management host', 403);
    if (request.headers.origin) {
      expect(request.headers.origin === `http://${request.headers.host}`, 'Cross-origin request denied', 403);
    }
    access = 'admin';
  }
  if (access === 'viewer') {
    const { pathname, searchParams } = new URL(request.url, 'http://localhost');
    const validation = /^\/api\/v1\/(retained|releases)\/[^/]+\/[^/]+\/(?:validate|deploy-form)$/.test(pathname);
    const plan = /^\/api\/v1\/deployments(?:\/[^/]+\/(?:start|stop|restart|update|rollback|recreate))?$/.test(pathname) &&
      searchParams.get('dryRun') === 'true';
    expect(request.method === 'GET' || (request.method === 'POST' && (validation || plan)),
      'This operation requires administrator access', 403, 'admin_required');
  }
  return access;
}

async function dispatch(request, headers, catalog, store, services, coordinator) {
  const { pathname } = new URL(request.url, 'http://localhost');
  // Public, read-only readiness used by the independent host verifier after boot.
  if (pathname === '/api/v1/build' && request.method === 'GET')
    return { version: services.updates?.version ?? 'development', revision: services.updates?.revision ?? '' };
  const { sessions, localUsers } = services;
  if (pathname.startsWith('/api/v1/auth/')) {
    expect(sessions, 'Operator sign-in is not configured', 503);
    if (pathname === '/api/v1/auth/session') {
      expect(request.method === 'GET', 'Expected GET', 405);
      return sessions.current(request);
    }
    expect(request.method === 'POST', 'Expected POST', 405);
    browserWrite(request, sessions.plainHttp);
    if (pathname === '/api/v1/auth/login') return sessions.login(request, await readSettings(request), headers);
    if (pathname === '/api/v1/auth/logout') return sessions.logout(request, headers);
    if (pathname === '/api/v1/auth/password') {
      const current = await sessions.currentIdentity(request);
      expect(current.provider === 'local' && localUsers, 'Password managed by identity provider', 403);
      const { currentPassword, newPassword } = await readSettings(request);
      if (!current.mustChangePassword || currentPassword !== undefined) {
        await sessions.verify(request, current.username, currentPassword);
      }
      expect(typeof newPassword === 'string', 'Expected newPassword');
      const change = () => localUsers.changePassword(current.username, newPassword, current.revision);
      const updated = await (services.updates ? services.updates.write(change) : change());
      if (current.mustChangePassword) return sessions.start(request, updated, headers);
      return sessions.logout(request, headers);
    }
    throw new RequestError(404, 'Unknown authentication route');
  }
  const access = await authorize(request, services);
  const run = () => route(request, catalog, store, services, access, coordinator);
  return services.updates && request.method !== 'GET' && !pathname.startsWith('/api/v1/hub-updates/')
    ? services.updates.write(run) : run();
}

export function createApi(catalog, store, services = {}) {
  // Site and retention changes need exclusive access to the whole fleet. Lifecycle actions
  // on separate, existing devices may proceed independently; a slow pull for one device
  // must not block a stop on another. Limit concurrent preparations to one.
  let tail = Promise.resolve();
  const writers = new Map();
  const reads = new Map();
  const coordinator = {
    // Only the server chooses the target. All viewers share a bounded, credential-free read.
    endpointCheck(target, fresh) {
      return this.read(target, async () => {
        let caBundle;
        try { ({ caBundle } = await withSiteTrust({ url: target.url })); }
        catch { return { endpoint: target.url, state: 'tls_failed', httpStatus: null, observedAt: new Date().toISOString() }; }
        const result = await checkVideoIPathEndpoint(target.url, undefined, caBundle);
        return { ...result, observedAt: new Date().toISOString() };
      }, { fresh, ttlMs: 4000 });
    },
    write(fn, keys = []) {
      const pending = keys.length ? keys.map(key => writers.get(key)) : [...writers.values()];
      const run = Promise.all([tail, ...pending]).then(async () => {
        reads.clear();
        try { return await fn(); } finally { reads.clear(); }
      });
      const settled = run.catch(() => {});
      if (keys.length) {
        for (const key of keys) writers.set(key, settled);
        settled.then(() => {
          for (const key of keys) if (writers.get(key) === settled) writers.delete(key);
        });
      } else {
        tail = settled;
        writers.clear();
      }
      return run;
    },
    read(key, fn, { fresh = false, ttlMs = 1000 } = {}) {
      const cached = reads.get(key);
      if (cached && (!fresh || cached.expires === Infinity) && Date.now() < cached.expires) return cached.promise;
      const entry = { expires: Infinity };
      const discard = () => { if (reads.get(key) === entry) reads.delete(key); };
      entry.promise = fn().then(result => {
        // Never extend a check's validity by caching its response.
        let ttl = ttlMs;
        if (key === 'overview') for (const row of result) {
          for (const at of [row.communicationEvidence?.observedAt, row.approvalEvidence?.observedAt, row.deviceConnection?.observedAt,
            ...(row.standbyReports ?? []).map(report => report.observedAt)]) {
            if (at) ttl = Math.min(ttl, Date.parse(at) + 30000 - Date.now());
          }
        }
        entry.expires = Date.now() + ttl;
        return result;
      }, error => { discard(); throw error; });
      reads.set(key, entry);
      return entry.promise;
    }
  };
  return createServer(async (request, response) => {
    if (services.web && !/^\/api(\/|$)/.test(new URL(request.url, 'http://localhost').pathname)) {
      try { return await services.web.serve(request, response); } catch (error) {
        console.error('Driver Hub web request failed:', error?.code ?? error?.name ?? 'unknown');
        if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return response.end();
      }
    }
    let status = 200;
    let body;
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    const metrics = services.timings && { calls: 0, bytes: 0, errors: 0, started: performance.now() };
    try {
      const run = () => dispatch(request, headers, catalog, store, services, coordinator);
      body = await (metrics ? nomadTiming.run(metrics, run) : run());
      if (body instanceof Accepted) {
        body = body.operation;
        status = 202;
        headers.Location = `/api/v1/operations/${body.id}`;
        headers['Preference-Applied'] = 'respond-async';
      } else if (body instanceof Imported) {
        status = body.created ? 201 : 200;
        body = body.detail;
        headers.Location = `/api/v1/retained/${body.record.driverId}/${encodeURIComponent(body.record.version)}`;
      }
    } catch (error) {
      ({ status, ...body } = publicError(error));
      if (status === 500) console.error('Driver Hub request failed:', error?.code ?? error?.name ?? 'unknown');
    }
    if (metrics) headers['Server-Timing'] = `hub;dur=${(performance.now() - metrics.started).toFixed(1)}, ` +
      `nomad;desc="${metrics.calls} calls, ${metrics.bytes} response bytes, ${metrics.errors} errors"`;
    response.writeHead(status, headers);
    response.end(JSON.stringify(body));
  });
}
