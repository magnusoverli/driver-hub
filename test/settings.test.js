import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as httpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import tls from 'node:tls';
import { ApiTokens } from '../src/api-tokens.js';
import { Deployments } from '../src/deployments.js';
import { readEnvironment } from '../src/environment.js';
import { createApi } from '../src/http.js';
import { Site } from '../src/site.js';
import { Nomad } from '../src/nomad.js';

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'driverhub-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function serve(t, services) {
  // Copies getters as getters, so a test can swap a reopened store in.
  const all = Object.defineProperties({ token: 'emergency' }, Object.getOwnPropertyDescriptors(services));
  const server = createApi(null, null, all).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  return async (method, path, body, token = 'emergency') => {
    const response = await fetch(`${base}${path}`, { method, body: body && JSON.stringify(body),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
    return { status: response.status, body: await response.json() };
  };
}

test('API tokens are shown once, stored only as hashes, keep their role across restarts and stop working when deleted', async t => {
  const root = await temporary(t);
  let apiTokens = await ApiTokens.open(root);
  const call = await serve(t, { get apiTokens() { return apiTokens; } });

  const viewer = await call('POST', '/api-tokens', { name: 'Monitoring', role: 'viewer' });
  assert.equal(viewer.status, 200);
  assert.match(viewer.body.token, /^dh_[\w-]{43}$/);
  assert.equal(viewer.body.createdBy, null);
  assert.equal((await call('POST', '/api-tokens', { name: 'monitoring', role: 'admin' })).body.code, 'token_name_taken');
  assert.equal((await call('POST', '/api-tokens', { name: ' padded', role: 'viewer' })).status, 400);
  assert.equal((await call('POST', '/api-tokens', { name: 'Other', role: 'owner' })).status, 400);
  const admin = await call('POST', '/api-tokens', { name: 'Deploy script', role: 'admin' });

  const listed = (await call('GET', '/api-tokens')).body.tokens;
  assert.deepEqual(listed.map(token => [token.name, token.role]), [['Monitoring', 'viewer'], ['Deploy script', 'admin']]);
  assert.ok(listed.every(token => !('token' in token) && !('hash' in token)));
  const stored = await readFile(join(root, 'api-tokens.json'), 'utf8');
  assert.ok(!stored.includes(viewer.body.token) && !stored.includes(admin.body.token));

  assert.equal((await call('GET', '/capabilities', undefined, viewer.body.token)).body.access, 'viewer');
  assert.equal((await call('GET', '/api-tokens', undefined, viewer.body.token)).status, 403);
  assert.equal((await call('GET', '/api-tokens', undefined, admin.body.token)).status, 200);
  assert.equal((await call('GET', '/capabilities', undefined, 'dh_unknown')).status, 401);

  apiTokens = await ApiTokens.open(root);
  assert.equal((await call('GET', '/capabilities', undefined, admin.body.token)).body.access, 'admin');
  assert.equal((await call('DELETE', `/api-tokens/${viewer.body.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api-tokens/${viewer.body.id}`)).status, 404);
  assert.equal((await call('GET', '/capabilities', undefined, viewer.body.token)).status, 401);
  assert.equal((await ApiTokens.open(root)).list().length, 1);
});

test('Inventory credentials stay in encrypted site settings and are cleared on target change', async t => {
  const root = await temporary(t);
  const site = await Site.open(root);
  const call = await serve(t, { site });
  const put = (address, fields = {}) => call('PUT', '/site/videoipath', {
    address, revision: site.state.revision, ...fields
  });
  const inventoryReader = { username: 'inventory-reader', password: 'reader-only-fixture' };
  const address = 'wss://inventory.test/x-driver/v1';
  assert.equal((await put(address.replace('wss:', 'ws:'), { inventoryReader })).status, 400);
  const result = await put(address, { inventoryReader });
  assert.equal(result.status, 200);
  assert.equal(result.body.videoipath.inventoryReaderUsername, inventoryReader.username);
  assert.ok(!JSON.stringify(result.body).includes(inventoryReader.password));
  assert.ok(!(await readFile(site.file)).includes(inventoryReader.password));
  assert.deepEqual((await Site.open(root)).state.videoipath.reader, inventoryReader);
  await put(address);
  assert.deepEqual(site.state.videoipath.reader, inventoryReader);
  assert.ok(!JSON.stringify(Deployments.forSite(site, {}).profile).includes(inventoryReader.username));
  await put(address, { inventoryReader: null });
  assert.equal(site.state.videoipath.reader, undefined);
  await put(address, { inventoryReader });
  await put('wss://another.test/x-driver/v1');
  assert.equal(site.state.videoipath.reader, undefined);
});

for (const tokenMode of ['shared', 'per-device']) {
  test(`Nomad namespace changes preserve the ${tokenMode} VideoIPath integration across restarts`, async t => {
    const root = await temporary(t);
    const site = await Site.open(root, {}, { client: () => ({ connection: async () => ({ state: 'connected' }) }) });
    const call = await serve(t, { site });
    const put = (part, fields) => call('PUT', `/site/${part}`, { revision: site.state.revision, ...fields });
    assert.equal((await put('nomad', { address: 'nomad.example' })).status, 200);
    const credentials = tokenMode === 'shared' ? { token: 'fixture-shared' } : { tokens: ['fixture-one', 'fixture-two'] };
    assert.equal((await put('videoipath', { address: 'vip.example', tokenMode, ...credentials,
      inventoryReader: { username: 'reader', password: 'fixture-password' } })).status, 200);
    await site.claim(site.state.videoipath.id, 'device-one');
    const profile = structuredClone(site.state.videoipath);
    const assignments = site.describe().videoipath;
    const switched = await put('nomad', { address: 'https://nomad.example:4646', namespace: 'driverhub' });
    assert.equal(switched.status, 200);
    assert.equal(switched.body.nomad.namespace, 'driverhub');
    assert.deepEqual(switched.body.videoipath, assignments);
    const reopened = await Site.open(root);
    assert.deepEqual(reopened.state.videoipath, profile);
    assert.deepEqual(reopened.describe().videoipath, assignments);
    assert.equal((await put('nomad', { address: 'other-nomad.example' })).body.videoipath.url, null);
  });
}

test('deployment and manager settings are validated, saved with the site and used by deployments', async t => {
  const root = await temporary(t);
  const open = () => Site.open(root, {}, { client: () => ({ address: null, namespace: 'default' }) });
  let site = await open();
  const call = await serve(t, { get site() { return site; },
    get deployments() { return Deployments.forSite(site, {}); }, environment: readEnvironment({}).entries });

  const initial = (await call('GET', '/site')).body;
  assert.deepEqual(initial.deployment, { nomadUiOrigin: null, sharedWriters: false });
  assert.deepEqual(initial.manager, { buildsEnabled: false, timings: false, buildsAvailable: false });
  assert.equal((await call('GET', '/capabilities')).body.sharedWriters, false);

  // Image distribution is Hub's own: there is no image host to set.
  assert.equal((await call('PUT', '/site/deployment', { revision: 0, imageHost: 'images.site' })).status, 400);
  for (const nomadUiOrigin of ['ftp://nomad.site', 'http://nomad.site/ui', 'https://user:pw@nomad.site',
    'http://nomad.site?x=1', 'http://nomad.site/#logs'])
    assert.equal((await call('PUT', '/site/deployment', { revision: 0, nomadUiOrigin })).status, 400, nomadUiOrigin);
  assert.equal((await call('PUT', '/site/deployment', { revision: 0, sharedWriters: null })).status, 400);
  assert.equal((await call('PUT', '/site/deployment', { revision: 0, address: 'nomad.site' })).status, 400);

  const saved = await call('PUT', '/site/deployment', { revision: 0,
    nomadUiOrigin: 'http://nomad.site:4646/', sharedWriters: true });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.deployment, { nomadUiOrigin: 'http://nomad.site:4646', sharedWriters: true });
  assert.equal((await call('GET', '/capabilities')).body.sharedWriters, true);
  assert.equal((await call('PUT', '/site/deployment', { revision: 0, sharedWriters: false })).body.code, 'revision_conflict');

  site = await open();
  const cleared = await call('PUT', '/site/deployment', { revision: 1, nomadUiOrigin: null });
  assert.deepEqual(cleared.body.deployment, { nomadUiOrigin: null, sharedWriters: true });

  assert.equal((await call('PUT', '/site/manager', { revision: 2, buildsEnabled: true })).body.code, 'builds_unavailable');
  const timed = await call('PUT', '/site/manager', { revision: 2, timings: true, buildsEnabled: false });
  assert.deepEqual(timed.body.manager, { buildsEnabled: false, timings: true, buildsAvailable: false });
  assert.equal((await open()).state.manager.timings, true);

  const environment = (await call('GET', '/site/environment')).body.settings;
  assert.ok(environment.some(setting => setting.name === 'DRIVER_HUB_DATA_DIR'));
});

test('a token goes to a remote Nomad over plain HTTP only once an administrator allows it', async t => {
  const clients = [];
  const site = await Site.open(await temporary(t), {}, { client: settings => {
    clients.push(new Nomad(settings.address, settings.token, settings.namespace, fetch, { plainHttp: settings.plainHttp }));
    return { connection: async () => ({ state: 'connected', namespace: settings.namespace }) };
  } });
  const call = await serve(t, { site });
  const cluster = { address: 'http://10.0.0.4:4646', token: 'acl-secret' };
  const refused = await call('PUT', '/site/nomad', { revision: 0, ...cluster });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.code, 'nomad_plain_http');
  assert.equal(clients.length, 0);

  const allowed = await call('PUT', '/site/nomad', { revision: 0, ...cluster, plainHttp: true });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.nomad.plainHttp, true);
  assert.equal(clients.at(-1).plainHttp, true);
  // The choice is kept until it is changed, and a token over HTTPS never needs it.
  assert.equal((await call('PUT', '/site/nomad', { revision: 1, address: cluster.address })).body.nomad.plainHttp, true);
  assert.equal((await call('PUT', '/site/nomad', { revision: 2, address: cluster.address, plainHttp: false })).status, 422);
});

test('namespace changes use the saved Nomad token, check access before saving and never forward it to another origin', async t => {
  const root = await temporary(t);
  const sent = [];
  const client = settings => new Nomad(settings.address, settings.token, settings.namespace, async (url, request) => {
    sent.push([url.origin, url.searchParams.get('namespace'), request.headers['X-Nomad-Token']]);
    if (url.pathname === '/v1/status/leader') return Response.json('test-leader');
    return url.searchParams.get('namespace') === 'denied' ? new Response(null, { status: 403 }) : Response.json([]);
  });
  const site = await Site.open(root, {}, { client });
  const call = await serve(t, { site });
  const put = (address, fields) => call('PUT', '/site/nomad', { address, revision: site.state.revision, ...fields });
  const address = 'https://nomad.example:4646';
  assert.equal((await put(address, { token: 'fixture-acl' })).status, 200);
  assert.equal((await put(address, { namespace: 'denied' })).body.code, 'nomad_access_denied');
  assert.deepEqual(sent.at(-1), [address, 'denied', 'fixture-acl']);
  assert.equal(site.describe().nomad.namespace, 'default');
  assert.equal((await put('nomad.example', { namespace: 'studio' })).body.nomad.tokenConfigured, true);
  assert.deepEqual(sent.at(-1), [address, 'studio', 'fixture-acl']);
  assert.equal((await Site.open(root)).state.nomad.token, 'fixture-acl');
  const other = 'https://nomad.example:8443';
  assert.equal((await put(other, {})).body.nomad.tokenConfigured, false);
  assert.ok(sent.filter(([origin]) => origin === other).every(([, , token]) => token === undefined));
});

test('an address-only move keeps the saved configuration; a failed check leaves the old address active', async t => {
  const root = await temporary(t);
  const from = 'http://192.0.2.1:4646', to = 'http://192.0.2.2:4646';
  let connected = true;
  const probes = [];
  const site = await Site.open(root, {}, { clusterOrigins: `${from},${to}`, client: settings => ({
    connection: async () => {
      probes.push(settings);
      return { state: connected ? 'connected' : 'no_leader' };
    }
  }) });
  const call = await serve(t, { site });
  const put = fields => call('PUT', '/site/nomad', { revision: site.state.revision, ...fields });
  assert.equal((await put({ address: from, token: 'fixture-acl', namespace: 'studio', datacenters: ['dc*'],
    distributionAddress: 'images.lan', plainHttp: true })).status, 200);
  const original = structuredClone(site.state.nomad);
  assert.equal((await put({ address: 'http://192.0.2.3:4646', sameCluster: true })).status, 422);
  assert.equal(probes.length, 1);
  connected = false;
  assert.equal((await put({ address: to, sameCluster: true })).body.code, 'nomad_not_ready');
  assert.deepEqual(site.state.nomad, original);
  connected = true;
  const moved = await put({ address: to, sameCluster: true });
  assert.equal(moved.status, 200);
  assert.ok(!JSON.stringify(moved.body).includes('fixture-acl'));
  assert.deepEqual(probes.at(-1), { ...original, address: to });
  assert.deepEqual((await Site.open(root)).state.nomad, { ...original, address: to });
  assert.equal((await put({ token: 'replacement' })).status, 200);
  assert.deepEqual(site.state.nomad, { ...original, address: to, token: 'replacement' });
  assert.equal((await put({ token: null })).body.nomad.tokenConfigured, false);
});

test('Save accepts independent edits offline; a later read still verifies the saved destination', async t => {
  const root = await temporary(t);
  const original = { address: 'http://192.0.2.1:8464', token: 'saved', plainHttp: true };
  let probes = 0;
  const site = await Site.open(root, { nomad: original }, { client: () => { probes++; throw Error('unexpected network access'); } });
  const call = await serve(t, { site });
  const put = fields => call('PUT', '/site/nomad', { revision: site.state.revision, saveOnly: true, ...fields });
  const moved = await put({ address: '192.0.2.2', sameCluster: true });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.nomad.address, 'http://192.0.2.2:8464');
  assert.equal((await put({ datacenters: ['studio'] })).status, 200);
  assert.equal((await put({ namespace: 'live' })).status, 200);
  assert.equal((await put({ distributionAddress: 'images.test' })).status, 200);
  assert.equal((await put({ plainHttp: false })).status, 200);
  assert.equal(site.state.nomad.token, 'saved');
  await assert.rejects(site.client(site.state.nomad).connection(), { code: 'nomad_plain_http' });
  const reopened = await Site.open(root);
  assert.equal(reopened.state.nomad.distributionAddress, 'images.test');
  await put({ plainHttp: true });
  await assert.rejects(site.client(site.state.nomad).connection(), { code: 'nomad_origin_approval_required' });
  assert.equal(probes, 0);
});

test('host approvals work before or after cutover without a restart and apply only to the exact move', async t => {
  const data = await temporary(t), root = join(data, 'site');
  const from = 'http://192.0.2.10:4646', to = 'http://192.0.2.20:4646', later = 'http://192.0.2.30:4646';
  const cli = (...args) => execFileSync(process.execPath, ['tools/nomad-origin.mjs', ...args], {
    env: { ...process.env, DRIVER_HUB_DATA_DIR: data }, stdio: 'pipe'
  });
  const seen = [];
  const options = { client: n => ({ connection: async () => {
    seen.push([n.address, n.token]);
    return { state: 'connected' };
  } }) };
  const site = await Site.open(root, { nomad: { address: from, plainHttp: true, token: 'fixture-acl' } }, options);
  const move = address => site.configure('nomad', { revision: site.state.revision, address, sameCluster: true });
  cli('approve', from, `${to}/`);
  cli('approve', from, to);
  assert.equal((await move(to)).nomad.originalAddress, from);
  assert.deepEqual(seen, [[to, 'fixture-acl']]);
  // A second move must still be approved from the original identity.
  cli('approve', to, later);
  await assert.rejects(move(later), { code: 'nomad_origin_approval_required' });
  assert.equal(seen.length, 1);
  assert.throws(() => cli('approve', from, 'http://*.example:4646'));
  assert.throws(() => cli('approve', from, `${later}/jobs`));
  await site.configure('nomad', { revision: site.state.revision, address: later, sameCluster: true, saveOnly: true });
  cli('approve', from, later);
  const check = current => current.client(current.state.nomad).connection();
  assert.equal((await check(site)).state, 'connected');
  const reopened = await Site.open(root, {}, options);
  assert.equal((await check(reopened)).state, 'connected');
  assert.deepEqual(seen.slice(1), [[later, 'fixture-acl'], [later, 'fixture-acl']]);
  cli('revoke', from, later);
  await assert.rejects(check(reopened), { code: 'nomad_origin_approval_required' });
  // Approval of one port doesn't cover another; it never overrides the HTTP token opt-in.
  await assert.rejects(move('http://192.0.2.20:8080'), { code: 'nomad_origin_approval_required' });
  await assert.rejects(site.configure('nomad', { revision: site.state.revision, address: to,
    sameCluster: true, plainHttp: false }), { code: 'nomad_plain_http' });
  assert.equal(seen.length, 3);
});

test('a moved HTTPS cluster authenticates its original identity before receiving requests', async t => {
  if (!tls.setDefaultCACertificates) return t.skip('Requires test-local TLS trust support');
  const root = await temporary(t);
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=old.test', '-addext', 'subjectAltName=DNS:old.test,IP:127.0.0.1',
      '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: root, stdio: 'ignore' });
  } catch (error) { if (error.code === 'ENOENT') return t.skip('Requires openssl'); throw error; }
  const cert = await readFile(join(root, 'cert.pem'), 'utf8'), previous = tls.getCACertificates();
  tls.setDefaultCACertificates([cert]);
  t.after(() => tls.setDefaultCACertificates(previous));
  const requests = [];
  const server = httpsServer({ cert, key: await readFile(join(root, 'key.pem')) }, (req, res) => {
    requests.push([req.headers.host, req.headers['x-nomad-token']]);
    res.end(JSON.stringify(req.url.startsWith('/v1/status/leader') ? 'leader' : []));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port, old = `old.test:${port}`;
  const site = await Site.open(root, { nomad: { address: `https://${old}`, token: 'fixture-acl' } });
  await site.configure('nomad', { address: '127.0.0.1', sameCluster: true, revision: 0 });
  const reopened = await Site.open(root);
  assert.equal((await reopened.client(reopened.state.nomad).connection()).state, 'connected');
  assert.deepEqual(requests, Array(4).fill([old, 'fixture-acl']));
  // A certificate valid for the new address alone cannot authorize reuse of the token.
  await assert.rejects(reopened.client(reopened.state.nomad, `https://unrelated.test:${port}`).connection(), /certificate/);
  assert.equal(requests.length, 4);
});

test('the Hub download address is validated, saved across restarts and preserved when omitted', async t => {
  const root = await temporary(t);
  const open = () => Site.open(root, {}, { client: () => ({ connection: async () => ({ state: 'connected' }) }) });
  let site = await open();
  const call = await serve(t, { get site() { return site; } });
  const configure = (revision, fields) => call('PUT', '/site/nomad', { revision, address: 'nomad.lan', ...fields });
  for (const distributionAddress of ['http://hub.lan', 'user@hub.lan', 'hub.lan/path', 'hub.lan:65536'])
    assert.equal((await configure(0, { distributionAddress })).status, 400);
  assert.equal((await configure(0, { distributionAddress: 'hub.lan:15481' })).status, 200);
  site = await open();
  assert.equal((await configure(1, {})).body.nomad.distributionAddress, 'hub.lan:15481');
  assert.equal((await configure(2, { distributionAddress: null })).body.nomad.distributionAddress, null);
});

test('a manager that can build lets administrators turn builds on', async t => {
  const site = await Site.open(await temporary(t), {}, { buildsAvailable: true });
  const call = await serve(t, { site });
  const saved = await call('PUT', '/site/manager', { revision: 0, buildsEnabled: true });
  assert.deepEqual(saved.body.manager, { buildsEnabled: true, timings: false, buildsAvailable: true });
});

test('the environment listing says where each startup setting comes from and never shows a secret', async t => {
  const entries = readEnvironment({ PORT: '9000', DRIVER_HUB_DATA_DIR: '/srv/hub', DRIVER_HUB_ADMIN_TOKEN: 'emergency-value',
    HOST: '' }).entries;
  const byName = Object.fromEntries(entries.map(entry => [entry.name, entry]));
  assert.deepEqual(byName.PORT, { name: 'PORT', secret: false, source: 'environment', value: '9000' });
  assert.deepEqual(byName.HOST, { name: 'HOST', secret: false, source: 'default', value: '127.0.0.1' });
  assert.equal(byName.DRIVER_HUB_IMAGES_DIR, undefined);
  assert.deepEqual(byName.DRIVER_HUB_DISTRIBUTION_PORT, { name: 'DRIVER_HUB_DISTRIBUTION_PORT', secret: false,
    source: 'default', value: '5481' });
  assert.equal(byName.DRIVER_HUB_DISTRIBUTION_ADDRESS.source, 'unset');
  assert.deepEqual(byName.DRIVER_HUB_ADMIN_TOKEN, { name: 'DRIVER_HUB_ADMIN_TOKEN', secret: true,
    source: 'environment', value: null });
  assert.equal(byName.DRIVER_HUB_BOOTSTRAP_PASSWORD_FILE.source, 'unset');
  assert.ok(!JSON.stringify(entries).includes('emergency-value'));

  const call = await serve(t, { environment: entries, apiTokens: { role: () => 'viewer' } });
  assert.equal((await call('GET', '/site/environment')).body.settings.length, entries.length);
  assert.equal((await call('GET', '/site/environment', undefined, 'viewer')).status, 403);
});

test('sign-in over plain HTTP is on by default and off when set to false', () => {
  assert.equal(readEnvironment({}).plainHttp, true);
  assert.equal(readEnvironment({ DRIVER_HUB_ALLOW_PLAIN_HTTP: 'false' }).plainHttp, false);
  const entry = readEnvironment({}).entries.find(e => e.name === 'DRIVER_HUB_ALLOW_PLAIN_HTTP');
  assert.deepEqual(entry, { name: 'DRIVER_HUB_ALLOW_PLAIN_HTTP', secret: false, source: 'default', value: 'true' });
});
