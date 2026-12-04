import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Catalog } from '../src/catalog.js';
import { GitHubReleases } from '../src/github.js';
import { createApi } from '../src/http.js';
import { ReleaseStore } from '../src/release-store.js';

const config = {
  schemaVersion: 1,
  inputs: [
    { name: 'host', type: 'string', required: true, minLength: 1, env: 'HOST' },
    { name: 'port', type: 'integer', required: false, minimum: 1, maximum: 65535, default: 443, env: 'PORT' },
    { name: 'credential', type: 'string', required: true, secret: true, file: '/run/secrets/device' }
  ]
};

function fixture() {
  const record = {
    schemaVersion: 1, driverId: 'meter', displayName: 'Example meter', version: '1.0.0',
    source: { commit: 'a'.repeat(40), directory: 'Drivers/Vendor/Example/Meter' },
    configuration: { file: 'driver-config.json', sha256: createHash('sha256').update(JSON.stringify(config)).digest('hex') },
    image: {
      digest: `sha256:${'b'.repeat(64)}`, platforms: ['linux/amd64'],
      archive: 'meter.oci.tar.gz', archiveSha256: 'c'.repeat(64)
    }
  };
  const release = {
    tag_name: 'drivers/meter/v1.0.0', draft: false, prerelease: false,
    assets: ['driver-release.json', 'driver-config.json', record.image.archive]
      .map((name, i) => ({ id: i + 1, name, state: 'uploaded' }))
  };
  const routes = new Map([
    ['/releases?per_page=50&page=1', [
      release, { ...release, draft: true }, { ...release, tag_name: 'v1.2.3' },
      { ...release, tag_name: 'drivers/meter/v1.1.0-rc.1' }, { ...release, assets: [] }
    ]],
    [`/releases/tags/${encodeURIComponent(release.tag_name)}`, release],
    ['/releases/assets/1', record], ['/releases/assets/2', config]
  ]);
  const github = new GitHubReleases(async url => {
    const key = url.slice(url.indexOf('/releases'));
    if (Buffer.isBuffer(routes.get(key))) return new Response(routes.get(key));
    return routes.has(key) ? Response.json(routes.get(key)) : new Response(null, { status: 404 });
  });
  return { catalog: new Catalog(github), routes, release, record };
}

async function serve(t, catalog, store) {
  const server = createApi(catalog, store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/v1/releases`;
}

test('API discovers published releases, with explicit prerelease opt-in', async t => {
  const base = await serve(t, fixture().catalog);
  const stable = await (await fetch(base)).json();
  assert.deepEqual(stable.releases, [
    { driverId: 'meter', version: '1.0.0', prerelease: false, displayName: 'Example meter' }
  ]);
  const all = await (await fetch(`${base}?prerelease=true`)).json();
  assert.equal(all.releases[1].version, '1.1.0-rc.1');
  assert.equal((await fetch(`${base}/meter/2.0.0`)).status, 404);
});

test('listing names each driver from one manifest, kept, and lists it without one', async () => {
  const { release, record } = fixture();
  const requests = [];
  let manifestFails = false;
  const github = new GitHubReleases(async url => {
    const path = url.slice(url.indexOf('/releases'));
    requests.push(path);
    if (path.startsWith('/releases?')) return Response.json([
      release, { ...release, tag_name: 'drivers/meter/v0.9.0' }
    ]);
    if (path === '/releases/assets/1') {
      return manifestFails ? new Response(null, { status: 503 }) : Response.json(record);
    }
    return new Response(null, { status: 404 });
  });
  const catalog = new Catalog(github);
  manifestFails = true;
  assert.deepEqual((await catalog.list(false, { named: true })).map(entry => entry.displayName),
    [undefined, undefined]);
  manifestFails = false;
  const named = await catalog.list(false, { named: true });
  assert.deepEqual(named.map(entry => entry.displayName), ['Example meter', 'Example meter']);
  const reads = requests.filter(path => path === '/releases/assets/1').length;
  await catalog.list(false, { named: true });
  assert.equal(requests.filter(path => path === '/releases/assets/1').length, reads);
  assert.equal((await catalog.list(false)).some(entry => 'displayName' in entry), false);
});

test('API validates the selected release without echoing supplied values', async t => {
  const base = await serve(t, fixture().catalog);
  const detail = await (await fetch(`${base}/meter/1.0.0`)).json();
  assert.deepEqual(detail.configuration, config);
  const post = settings => fetch(`${base}/meter/1.0.0/validate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings)
  });
  const invalid = await (await post({ port: 70000, credential: 'raw-value', extra: true })).json();
  assert.deepEqual(invalid, { valid: false, errors: [
    { field: 'extra', code: 'unknown_input' }, { field: 'host', code: 'required' },
    { field: 'port', code: 'out_of_range' }, { field: 'credential', code: 'secret_reference_required' }
  ] });
  assert.deepEqual(await (await post({ host: 'device', credential: { secretRef: 'device/key' } })).json(),
    { valid: true, errors: [] });
  assert.equal((await post([])).status, 400);
  assert.equal((await post({ host: 'x'.repeat(65536) })).status, 413);
});

test('mismatched identity, checksum, and missing archive fail closed', async t => {
  const { catalog, routes, release, record } = fixture();
  const url = `${await serve(t, catalog)}/meter/1.0.0`;
  record.version = '1.0.1';
  assert.equal((await fetch(url)).status, 422);
  record.version = '1.0.0';
  routes.set('/releases/assets/2', { schemaVersion: 1, inputs: [] });
  assert.equal((await fetch(url)).status, 422);
  routes.set('/releases/assets/2', config);
  release.assets.pop();
  assert.equal((await fetch(url)).status, 422);
});

test('published deployment form describes defaults and validates driver input without a configured site', async t => {
  const base = await serve(t, fixture().catalog);
  const post = body => fetch(`${base}/meter/1.0.0/deploy-form`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const form = await (await post({})).json();
  assert.equal(form.inheritsSite, false);
  assert.deepEqual(form.fields.find(f => f.name === 'port'), { ...config.inputs[1], source: 'operator' });
  assert.equal(form.fields.find(f => f.source === 'identity').env, 'VIDEOIPATH_NODE_ID');
  assert.deepEqual(form.validation.errors.map(e => e.field), ['host', 'credential']);
  assert.equal((await post({ inheritSite: true })).status, 409);
  assert.equal((await post({ inheritSite: 'true' })).status, 400);
  assert.equal((await post({ nodeId: 'invalid' })).status, 400);
  assert.equal((await post({ settings: [] })).status, 400);
  const invalid = await (await post({ settings: { credential: { secretRef: 'not/a/key' }, host: 'device' } })).json();
  assert.deepEqual(invalid.validation, { valid: false, errors: [{ field: 'credential', code: 'invalid_secret_key' }] });
  assert.ok(!JSON.stringify(invalid).includes('not/a/key'));
});

test('GitHub outages are distinguishable from an empty catalog', async t => {
  const source = new GitHubReleases(async () => new Response(null, { status: 503 }));
  const base = await serve(t, new Catalog(source));
  assert.equal((await fetch(base)).status, 502);
});

test('release discovery continues past a page of unrelated tags', async () => {
  const { release } = fixture();
  const pages = [];
  const github = new GitHubReleases(async url => {
    const page = new URL(url).searchParams.get('page');
    pages.push(page);
    return Response.json(page === '1' ? Array(50).fill({ tag_name: 'other', draft: false }) : [release]);
  });
  assert.equal((await new Catalog(github).list(false)).length, 1);
  assert.deepEqual(pages, ['1', '2']);
});

test('update discovery compares upstream with the installed software version and preserves build IDs', async () => {
  const { catalog, routes, release } = fixture();
  routes.set('/releases?per_page=50&page=1', [
    ...['1.2.2', '1.10.0', '2.0.0-rc.1'].map(v => ({ ...release, tag_name: `drivers/meter/v${v}` })),
    { ...release, tag_name: 'drivers/camera/v4.0.0' }
  ]);
  const deployed = [
    { nodeId: 'a', driverId: 'meter', version: '1.2.2' },
    { nodeId: 'b', driverId: 'meter', version: '1.10.0+rebuilt' },
    { nodeId: 'c', driverId: 'meter', version: '0.0.0-local.custom' }
  ];
  assert.deepEqual(await catalog.updates(deployed), [{ ...deployed[0], availableVersion: '1.10.0' }]);
  const build = { driverId: 'meter', version: deployed[2].version, origin: 'customer' };
  for (const [softwareVersion, suggest] of [['1.3.0', true], ['1.10.0', false], ['1.11.0', false], ['nightly', false]]) {
    const updates = await catalog.updates([deployed[2]], { list: async () => [{ ...build, softwareVersion }] });
    assert.deepEqual(updates, suggest ? [{ ...deployed[2], availableVersion: '1.10.0' }] : []);
  }
});

test('checksummed but unsupported settings rules are rejected before preflight', async () => {
  const { catalog, record, routes } = fixture();
  const unsupported = structuredClone(config);
  unsupported.inputs[0].pattern = '^example';
  routes.set('/releases/assets/2', unsupported);
  record.configuration.sha256 = createHash('sha256').update(JSON.stringify(unsupported)).digest('hex');
  await assert.rejects(catalog.load('meter', '1.0.0'), /Unsupported input property/);
});

async function retentionFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'driver-hub-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context = fixture();
  // Opaque binary fixture: retention checks transport integrity, not OCI contents.
  const bytes = Buffer.from([0, 0xff, 0x80, 0x10]);
  context.record.image.archiveSha256 = createHash('sha256').update(bytes).digest('hex');
  context.routes.set('/releases/assets/3', bytes);
  const base = await serve(t, context.catalog, new ReleaseStore(root));
  const url = base.replace('/releases', '/retained/meter/1.0.0');
  return { ...context, root, bytes, url };
}

test('concurrent retention publishes one copy; saved preflight survives restart without upstream', async t => {
  const { root, bytes, url, record } = await retentionFixture(t);
  const downloads = await Promise.all([fetch(url, { method: 'PUT' }), fetch(url, { method: 'PUT' })]);
  assert.deepEqual(downloads.map(response => response.status), [200, 200]);
  const entries = await readdir(root);
  assert.equal(entries.length, 1);
  assert.deepEqual(await readFile(join(root, entries[0], 'image.oci.tar.gz')), bytes);

  const offline = new Catalog(new GitHubReleases(async () => { throw new Error('unexpected upstream call'); }));
  const restarted = (await serve(t, offline, new ReleaseStore(root))).replace('/releases', '/retained/meter/1.0.0');
  assert.deepEqual(await (await fetch(restarted)).json(), { record, configuration: config });
  const check = await fetch(`${restarted}/validate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal((await check.json()).valid, false);
});

test('failed retention leaves no partial version; retry succeeds and replacement is rejected', async t => {
  const { root, bytes, url, routes, record } = await retentionFixture(t);
  const put = () => fetch(url, { method: 'PUT' });
  routes.set('/releases/assets/3', Buffer.from('broken'));
  assert.equal((await put()).status, 422);
  assert.deepEqual(await readdir(root), []);
  assert.equal((await fetch(url)).status, 404);
  routes.set('/releases/assets/3', bytes);
  assert.equal((await put()).status, 200);
  routes.delete('/releases/assets/3');
  assert.equal((await put()).status, 200);
  record.image.digest = `sha256:${'e'.repeat(64)}`;
  assert.equal((await put()).status, 409);
  assert.notEqual((await (await fetch(url)).json()).record.image.digest, record.image.digest);
});
