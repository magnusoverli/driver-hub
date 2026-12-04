import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Deployments } from '../src/deployments.js';
import { InventoryReader } from '../src/inventory-reader.js';

// Sanitized projection from 2026.4.0 a63513d27299fbe111257fadf1b096fb1fed2c6d.
// UUIDs, account and revisions are substituted; discovery-only and lifecycle states are simulated.
const fixture = JSON.parse(await readFile(new URL('./fixtures/spec23-inventory.json', import.meta.url)));
const records = fixture.data.config.devman.driverConfig._items;
const nodeId = records[1].config.customSettings['com.nevion.spec23.node_id'];
const profile = { id: 'lab', url: 'wss://inventory.test/x-driver/v1', mode: 'per-device' };
const reader = { username: 'inventory-reader', password: 'reader-fixture' };

function lab() {
  const site = { state: { videoipath: { ...profile, reader } } };
  const state = { rows: [records[0]], calls: [], authorized: true, valid: true, time: Date.now() };
  const service = new InventoryReader(site, async (url, options) => {
    state.calls.push(url);
    if (url.pathname === '/api/_session') {
      return { json: { ok: state.valid }, cookies: ['VipathSession=fixture; Secure', 'XSRF-TOKEN=fixture'] };
    }
    assert.equal(options.headers.cookie, 'VipathSession=fixture; XSRF-TOKEN=fixture');
    const wrap = data => ({ json: { header: fixture.header, data } });
    if (url.pathname === '/api/getCurrentUser') {
      assert.equal(options.headers['X-XSRF-TOKEN'], 'fixture');
      return wrap({ user: { name: reader.username, isAdmin: false,
        permissions: { type: 'adhoc', permissions: { global: { roleIds: state.authorized ? ['device_access'] : [] } } } } });
    }
    if (url.pathname.endsWith('/device/verbs/*')) return wrap({ config: { security: { users: { roles: {
      _items: [{ _id: 'device_access', permissions: { byResourceType: { device: { verbs: ['read'] } } } }]
    } } } } });
    const collection = _items => wrap({ config: { devman: { driverConfig: { _items } } } });
    if (url.pathname.includes('/collector/inspect/nodeStatus/')) {
      const field = url.pathname.includes('syncSeverity') ? 'syncSeverity' : 'reachable';
      return wrap({ status: { collector: { inspect: { nodeStatus: { _items: state[field] ?? [] } } } } });
    }
    if (url.pathname.includes('/network/nGraphElements/')) {
      if (state.noTopologyAccess) throw new Error('Denied');
      return wrap({ config: { network: { nGraphElements: { _items: state.topology ?? [] } } } });
    }
    if (url.pathname.endsWith('/status/devices/*/state,stateName,connectivity,alarms,config/desc/label/**')) {
      return wrap({ status: { devices: { _items: state.statusRows ?? [] } } });
    }
    if (url.pathname.endsWith('*/config/driver/name')) return collection(state.rows.map(({ _id, _rev }) =>
      ({ _id, _rev, config: { driver: { name: 'spec23' } } })));
    assert.ok(url.pathname.endsWith("/*%20where%20config.driver.name='spec23'/config/customSettings/com.nevion.spec23.node_id"));
    return collection(state.projected ?? state.rows);
  }, () => state.time);
  return { state, site, service, observe: () => service.observe(profile, nodeId) };
}

test('Inventory membership follows configuration across discovery, connection, stop and removal', async () => {
  const { state, service } = lab();
  const job = { ID: `driverhub-${nodeId}`, Version: 1,
    Meta: { spec: JSON.stringify({ nodeId, driverId: 'meter', version: '1.0.0', settings: {}, videoIPath: profile }) },
    TaskGroups: [{ Count: 1, Tasks: [{ Services: [{}] }] }] };
  const deployments = new Deployments({ inventory: service, nomad: { checks: async () => ({
    check: { Check: 'driver-communication', Task: 'driver', Status: 'success', Timestamp: Math.floor(Date.now() / 1000) }
  }) } });
  let allocations = [];
  const check = async (communication, approval) => {
    state.time += 10_000;
    const row = await deployments.observe(job, allocations);
    assert.equal(row.communication, communication);
    assert.equal(row.approval, approval);
    assert.equal(Date.parse(row.approvalEvidence.observedAt), state.time);
  };
  await check('unknown', 'not-added');
  allocations = [{ ID: 'current', JobVersion: 1, ClientStatus: 'running', DesiredStatus: 'run' }];
  await check('driver-reports-connected', 'not-added');
  state.rows = records;
  await check('driver-reports-connected', 'verified');
  state.authorized = false;
  await check('driver-reports-connected', 'unknown');
  state.authorized = true;
  job.TaskGroups[0].Count = 0;
  const requests = state.calls.length;
  const skipped = await deployments.observe(job, allocations, { overview: true });
  assert.deepEqual(skipped.approvalEvidence, { reason: 'stopped' });
  assert.equal(state.calls.length, requests);
  await check('unknown', 'verified');
  state.rows = [];
  await check('unknown', 'not-added');
});

test('Devices in a previous Nomad namespace report Inventory membership by exact node UUID', async () => {
  const { state, service, site } = lab();
  const binding = { address: 'https://nomad.example', namespace: 'default' };
  const spec = { nodeId, driverId: 'meter', version: '1.0.0', videoIPath: profile };
  const device = { spec, previous: null, running: true, image: 'meter:test' };
  const record = { ...new Deployments({ nomad: binding }).identity(nodeId), device, binding, runtimeRevision: 1 };
  const job = { ID: `driverhub-${nodeId}`, Namespace: binding.namespace, Version: 1, JobModifyIndex: 1,
    Meta: { managed_by: 'driver-hub', hub_owner: 'lab', spec: JSON.stringify(spec) },
    TaskGroups: [{ Name: 'device', Count: 1, Tasks: [{ Name: 'driver', Driver: 'docker', Config: { image: device.image }, Services: [{}] }] }] };
  site.journal = { owner: 'lab', records: new Map([[nodeId, record]]) };
  site.state.nomad = { ...binding, namespace: 'driverhub' };
  site.state.deployment = {};
  site.client = settings => ({ ...settings, get: async () => {
    assert.deepEqual(settings, binding);
    return job;
  }, allocations: async () => [{ ID: 'active', ClientStatus: 'running', DesiredStatus: 'run', JobVersion: 1 }],
  checks: async () => ({ control: { Task: 'driver', Check: 'driver-communication', Status: 'success', Timestamp: Math.floor(Date.now() / 1000) } }) });
  const deployments = Deployments.forSite(site, { inventory: service });
  for (const [rows, approval, reason] of [
    [[records[0]], 'not-added', 'no_inventory_match'],
    [records, 'verified', 'inventory_match']
  ]) {
    state.rows = rows;
    state.time += 10_000;
    const [row] = await deployments.overview();
    assert.equal(row.namespace, 'default');
    assert.equal(row.communication, 'driver-reports-connected');
    assert.equal(row.approval, approval);
    assert.equal(row.approvalEvidence.reason, reason);
    assert.equal(row.approvalEvidence.endpoint, 'https://inventory.test');
    assert.equal(row.approvalEvidence.device?.id, approval === 'verified' ? records[1]._id : undefined);
  }
  device.running = false;
  job.TaskGroups[0].Count = 0;
  state.time += 10_000;
  const requests = state.calls.length;
  const [stopped] = await deployments.overview();
  assert.equal(stopped.requested, 'stopped');
  assert.deepEqual(stopped.approvalEvidence, { reason: 'stopped' });
  assert.equal(state.calls.length, requests);
});

test('Inspect sync severity, reachability and addition are independent observations', async () => {
  const { state, observe } = lab();
  state.rows = records;
  const deviceId = records[1]._id;
  for (const syncSeverity of [2, 1, 3, 0]) {
    state.time += 10000;
    state.syncSeverity = [{ deviceId, syncSeverity }];
    state.reachable = [{ deviceId, reachable: false }];
    assert.deepEqual((await observe()).approvalEvidence.device, { id: deviceId, syncSeverity, reachable: false });
  }
  state.time += 10000;
  state.syncSeverity = [{ deviceId, syncSeverity: 42 }];
  assert.deepEqual((await observe()).approvalEvidence.device, { id: deviceId, reachable: false });
});

test('an integrated and reachable device is only in topology after placement on the map', async () => {
  const { state, observe, service } = lab();
  const id = records[1]._id;
  state.rows = records;
  const device = async () => {
    state.time += 10000;
    return (await observe()).approvalEvidence.device;
  };
  state.syncSeverity = [{ deviceId: id, syncSeverity: 1 }];
  state.reachable = [{ deviceId: id, reachable: true }];
  const integrated = { id, syncSeverity: 1, reachable: true };
  const maps = [{ cType: 'Topology', visible: true, x: 0, y: 20 }];
  state.topology = [{ _id: 'other', type: 'baseDevice', isVirtual: false, maps },
    { _id: id, type: 'baseDevice', isVirtual: true, maps }];
  assert.deepEqual(await device(), integrated);
  state.topology = [{ _id: id, type: 'baseDevice', isVirtual: false, maps: [] }];
  assert.deepEqual(await device(), { ...integrated, inTopology: false });
  state.topology[0].maps = maps;
  assert.deepEqual(await device(), { ...integrated, inTopology: true });
  assert.ok(state.calls.some(url => url.pathname.endsWith('/_id,type,isVirtual,maps/**')));
  state.noTopologyAccess = true;
  const lastPlacementRead = (await observe()).approvalEvidence.sources.placement.lastReadAt;
  assert.deepEqual(await device(), integrated);
  assert.equal((await service.status()).state, 'partial');
  assert.deepEqual((await observe()).approvalEvidence.sources.placement,
    { reason: 'inventory_unavailable', lastReadAt: lastPlacementRead });
  state.rows = [];
  assert.equal((await device()), undefined);
});

test('a failed probe is not a driver-reported disconnection', async () => {
  const job = { ID: `driverhub-${nodeId}`, Version: 2, Meta: { spec: JSON.stringify({ nodeId, driverId: 'meter', version: '1.0.0' }) },
    TaskGroups: [{ Count: 1, Tasks: [{ Services: [{ Checks: [{ Name: 'device-connection' }, { Name: 'driver-communication' }] }] }] }] };
  const now = Math.floor(Date.now() / 1000);
  const device = { Check: 'device-connection', Task: 'driver', Status: 'failure', Timestamp: now, Output: 'nomad: timeout' };
  const combined = { Check: 'driver-communication', Task: 'driver', Status: 'failure', Timestamp: now };
  const deployments = new Deployments({ nomad: { checks: async () => ({ device, combined }) } });
  const allocations = [{ ID: 'current', JobVersion: 2, DesiredStatus: 'run', ClientStatus: 'running' }];
  const observe = () => deployments.observe(job, allocations);
  assert.equal((await observe()).deviceConnection.state, 'unknown');
  Object.assign(device, { StatusCode: 503, Output: '{"state":"disconnected","detail":"Device read timed out"}' });
  assert.equal((await observe()).deviceConnection.state, 'disconnected');
  assert.equal((await observe()).deviceConnection.detail, 'Device read timed out');
  device.Output = JSON.stringify({ state: 'disconnected', detail: 'é'.repeat(1024) });
  assert.equal((await observe()).deviceConnection.state, 'unknown');
  const lastExchangeAt = new Date(now * 1000).toISOString();
  Object.assign(device, { StatusCode: 203, Status: 'success', Output: JSON.stringify({ state: 'connected', lastExchangeAt }) });
  assert.equal((await observe()).deviceConnection.lastExchangeAt, lastExchangeAt);
  Object.assign(device, { StatusCode: 200, Output: 'nomad: http ok' });
  const row = await observe();
  assert.equal(row.deviceConnection.state, 'connected');
  assert.equal(row.communication, 'check-failed');
  device.Timestamp -= 31;
  assert.equal((await observe()).deviceConnection.state, 'unknown');
});

test('one refresh for concurrent readers; credentials, missing profiles and different sites fence results', async () => {
  const { state, site, service, observe } = lab();
  state.rows = records;
  const results = await Promise.all(Array.from({ length: 40 }, observe));
  assert.ok(results.every(result => result.approval === 'verified'));
  assert.equal(state.calls.filter(url => url.pathname.endsWith('/config/driver/name')).length, 1);
  assert.equal((await service.observe(undefined, nodeId)).approval, 'unknown');
  const other = { ...profile, url: 'wss://other.test/x-driver/v1' };
  assert.equal((await service.observe(other, nodeId)).approval, 'unknown');
  site.state.videoipath = { ...other, reader: { ...reader } };
  state.rows = [];
  assert.equal((await service.observe(other, nodeId)).approval, 'not-added');
  assert.equal((await observe()).approval, 'unknown');
  assert.equal(state.calls.at(-1).hostname, 'other.test');
  site.state.videoipath.reader = { ...reader, password: 'expired' };
  state.valid = false;
  assert.equal((await service.observe(other, nodeId)).approvalEvidence.reason, 'authentication_failed');
});

test('reject incomplete projections, duplicate UUIDs and restricted visibility', async () => {
  const { state, observe } = lab();
  state.rows = records;
  for (const projected of [[], records.slice(0, 1), [{ ...records[1], _rev: 'changed' }], [{}]]) {
    state.time += 10_000;
    state.projected = projected;
    assert.equal((await observe()).approvalEvidence.reason, 'invalid_response');
  }
  state.projected = undefined;
  state.time += 10_000;
  state.rows = [records[1], { ...records[1], _id: 'duplicate' }];
  assert.equal((await observe()).approvalEvidence.reason, 'duplicate_match');
  state.time += 10_000;
  state.rows = [];
  state.authorized = false;
  assert.equal((await observe()).approvalEvidence.reason, 'insufficient_visibility');
});

test('device status is joined by Inventory key, independent of allocation state or matching labels', async () => {
  const { state, observe, service } = lab();
  state.rows = records;
  const id = records[1]._id;
  state.statusRows = [
    { _id: 'unrelated', stateName: 'Enabled', config: { desc: { label: 'Same label' } } },
    { _id: id, stateName: 'Disabled', state: 2, connectivity: { reachable: false }, alarms: [],
      config: { desc: { label: 'Same label' }, privateSetting: 'never returned' } }
  ];
  const result = await observe();
  assert.deepEqual(result.approvalEvidence.device, {
    id, label: 'Same label', stateName: 'Disabled', state: 2, connectivity: { reachable: false }, alarms: []
  });
  const hub = new Deployments({ inventory: service, nomad: {
    address: 'https://nomad.test', namespace: 'default', get: async () => null
  } });
  const saved = await hub.savedView({ ...hub.identity(nodeId), device: { running: true,
    spec: { nodeId, driverId: 'example', version: '0.6.0', videoIPath: profile } } }, false);
  assert.equal(saved.runtimeState, 'missing');
  assert.equal(saved.communication, 'unknown');
  assert.deepEqual(saved.approvalEvidence, result.approvalEvidence);
  state.time += 10_000;
  state.statusRows = [];
  const missing = await observe();
  assert.equal(missing.approval, 'verified');
  assert.deepEqual(missing.approvalEvidence.device, { id });
  state.time += 10_000;
  state.projected = [];
  assert.equal((await observe()).approvalEvidence.device, undefined);
});

test('the reader reports its own failure once, the same one every device is given', async () => {
  const { state, site, service, observe } = lab();
  state.rows = records;
  state.syncSeverity = records.map(r => ({ deviceId: r._id, syncSeverity: 1 }));
  state.reachable = records.map(r => ({ deviceId: r._id, reachable: true }));
  state.topology = records.map(r => ({ _id: r._id, type: 'baseDevice', isVirtual: false, maps: [] }));
  state.statusRows = records.map(r => ({ _id: r._id, stateName: 'normal' }));
  const healthy = await service.status();
  assert.equal(healthy.state, 'reading');
  assert.equal(healthy.observedAt, new Date(state.time).toISOString());
  assert.equal(healthy.sources.placement.lastReadAt, healthy.observedAt);
  assert.ok(!state.calls.some(url => url.pathname.endsWith('/about/version')));
  state.time += 10_000;
  state.projected = [];
  const status = await service.status();
  assert.deepEqual(status, { state: 'failing', reason: 'invalid_response', observedAt: new Date(state.time).toISOString() });
  assert.equal((await observe()).approvalEvidence.reason, status.reason);
  assert.equal(state.calls.filter(url => url.pathname.endsWith('/config/driver/name')).length, 2);
  site.state.videoipath = { ...profile, url: 'ws://inventory.test/x-driver/v1', reader };
  assert.deepEqual(await service.status(), { state: 'failing', reason: 'https_required' });
  site.state.videoipath = { ...profile };
  assert.equal(await service.status(), undefined);
});

test('a fresh status reads VideoIPath again instead of returning the last few seconds\' reading', async () => {
  const { state, service } = lab();
  state.rows = records;
  const profileReads = () => state.calls.filter(url => url.pathname === '/api/getCurrentUser').length;
  await service.status();
  await service.status();
  assert.equal(profileReads(), 1);
  state.authorized = false;
  assert.equal((await service.status({ fresh: true })).reason, 'insufficient_visibility');
  assert.equal(profileReads(), 2);
});
