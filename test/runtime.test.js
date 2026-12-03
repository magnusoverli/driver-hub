import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { buildOci } from '../src/builds.js';
import { Images } from '../src/images.js';
import { createJob } from '../src/job.js';
import { Nomad } from '../src/nomad.js';
import { Deployments } from '../src/deployments.js';
import { previewPreparation } from '../src/prewarm.js';
import { Site } from '../src/site.js';

const run = promisify(execFile);
async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'driverhub-runtime-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

test('Buildx builds an OCI image; a clean OCI client pulls it from the image service', {
  skip: !process.env.DRIVER_HUB_TEST_DOCKER
}, async t => {
  const dir = await workspace(t);
  await writeFile(join(dir, 'Dockerfile'), 'FROM scratch\nCOPY marker /marker\nCMD ["/marker"]\n');
  await writeFile(join(dir, 'marker'), randomUUID());
  await buildOci('.', dir, 'linux/amd64');
  const meta = JSON.parse(await readFile(join(dir, 'metadata.json')));
  const digest = meta['containerimage.digest'];
  const archive = join(dir, 'archive.gz');
  await writeFile(archive, gzipSync(await readFile(join(dir, 'image.tar'))));
  const images = new Images(join(dir, 'images'));
  const key = await images.publish({ driverId: 'probe', version: '1.0.0', image: { digest, platforms: ['linux/amd64'] } }, archive);
  const distributionImage = `driverhub-runtime-test:${randomUUID()}`;
  await run('docker', ['build', '-t', distributionImage, '.'], { timeout: 180000 });
  t.after(() => run('docker', ['image', 'rm', distributionImage]));
  const { stdout: container } = await run('docker', ['run', '-d', '--rm',
    '-v', `${images.root}:/images:ro`, '-e', 'DRIVER_HUB_IMAGES_DIR=/images', '-e', 'PORT=5000', distributionImage,
    'node', 'src/image-service.js']);
  try {
    const image = `localhost:5000/driverhub/${key}@${digest}`;
    await run('docker', ['run', '--rm', '--network', `container:${container.trim()}`, 'regclient/regctl:v0.8.3',
      '--host', 'reg=localhost:5000,tls=disabled', 'image', 'copy', image, 'ocidir:///tmp/pulled:verified'],
    { timeout: 120000 });
  } finally {
    await run('docker', ['stop', container.trim()]);
  }
});

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('isolated Nomad server persists a staged job and rejects stale writes', {
  skip: !process.env.DRIVER_HUB_TEST_NOMAD
}, async t => {
  const dir = await workspace(t);
  const [http, rpc, serf] = await Promise.all([freePort(), freePort(), freePort()]);
  const config = join(dir, 'agent.json');
  await writeFile(config, JSON.stringify({
    name: 'driverhub-acceptance', bind_addr: '127.0.0.1', ports: { http, rpc, serf },
    advertise: { http: `127.0.0.1:${http}`, rpc: `127.0.0.1:${rpc}`, serf: `127.0.0.1:${serf}` },
    data_dir: join(dir, 'data'), disable_update_check: true, server: { enabled: true, bootstrap_expect: 1 }
  }));
  const agent = spawn(process.env.DRIVER_HUB_TEST_NOMAD, ['agent', '-config', config]);
  let diagnostics = '';
  for (const stream of [agent.stdout, agent.stderr]) stream.on('data', bytes => { diagnostics = (diagnostics + bytes).slice(-4096); });
  const closed = once(agent, 'close');
  try {
    const address = `http://127.0.0.1:${http}`;
    let leader;
    for (let i = 0; i < 60 && !leader; i++) {
      assert.equal(agent.exitCode, null, diagnostics);
      try { leader = await (await fetch(`${address}/v1/status/leader`)).json(); } catch { /* starting */ }
      if (!leader) await delay(250);
    }
    assert.ok(leader, 'Nomad did not elect a leader');
    // A newly elected server may not have its Variables encryption key yet.
    let active = false;
    for (let i = 0; i < 40 && !active; i++) {
      const { stdout } = await run(process.env.DRIVER_HUB_TEST_NOMAD, ['operator', 'root', 'keyring', 'list', `-address=${address}`]);
      active = /\bactive\b/i.test(stdout);
      if (!active) await delay(250);
    }
    assert.ok(active, 'Nomad keyring did not become ready');
    const nomad = new Nomad(address, null);
    assert.deepEqual(await nomad.connection(), { state: 'connected', namespace: 'default' });
    // The Dashboard lists Hub allocations even on a cluster with no clients.
    assert.deepEqual(await nomad.hubAllocations(), []);
    const job = createJob({
      spec: { nodeId: randomUUID(), driverId: 'probe', version: '1.0.0', settings: {} },
      release: { record: { image: { platforms: ['linux/amd64'] } }, configuration: { inputs: [], controlHealth: { port: 8080, path: '/control' } } },
      namespace: 'default', datacenters: ['dc1'], running: false, previous: null, migrated: false,
      image: `images.internal/driverhub/probe@sha256:${createHash('sha256').update('probe').digest('hex')}`
    });
    const writeToken = () => nomad.ensureRegistrationToken(job.ID, 'vip_example', 'public-test-marker');
    const created = await nomad.submit(job, 0, writeToken);
    await writeToken();
    await assert.rejects(nomad.ensureRegistrationToken(job.ID, 'vip_example', 'different-test-marker'), /different content/);
    const saved = await nomad.get(job.ID);
    const redundantSpec = { ...JSON.parse(job.Meta.spec), nodeId: randomUUID(), settings: { replicas: 3 } };
    const redundant = createJob({
      spec: redundantSpec, image: job.TaskGroups[0].Tasks[0].Config.image, running: false,
      release: { record: { image: { platforms: ['linux/amd64'] } }, configuration: { schemaVersion: 3,
        standby: 'nomad-lock-v1', controlHealth: { port: 8080, path: '/control' },
        inputs: [{ name: 'replicas', type: 'integer', env: 'DRIVER_REPLICAS', required: false,
          minimum: 1, maximum: 3, default: 1 }] } }, namespace: 'default', datacenters: ['dc1']
    });
    await nomad.submit(redundant, 0);
    const normalized = await nomad.get(redundant.ID);
    assert.equal(normalized.TaskGroups[0].Update.HealthCheck, 'manual');
    await new Deployments({ nomad }).advanceStandbyRollouts();
    new Deployments({ nomad }).validate(normalized);
    normalized.TaskGroups[0].Count = 3;
    new Deployments({ nomad }).validate(normalized);
    assert.equal((await nomad.plan(normalized)).schedulable, false, 'there are no eligible clients');
    assert.equal(saved.JobModifyIndex, created.revision);
    const dry = await nomad.plan(saved);
    assert.equal(dry.currentRevision, saved.JobModifyIndex);
    assert.equal(dry.schedulable, true);
    // A genuine Nomad planner accepts the preparation batch spec, but this isolated server
    // has no client to warm. Preview must report that without creating the batch job.
    const preparation = await previewPreparation(nomad, saved, { NodeID: randomUUID() });
    assert.equal(preparation.schedulable, false);
    assert.ok(Array.isArray(await nomad.evaluations(job.ID)));
    assert.equal((await nomad.versions(job.ID)).Versions[0].ID, job.ID);
    assert.equal(saved.TaskGroups[0].Count, 0);
    assert.equal((await nomad.list()).find(j => j.ID === job.ID).Meta.managed_by, 'driver-hub');
    await assert.rejects(nomad.submit(job, 0), error => error.status === 409);

    // Exercise the actual manager record against Nomad's normalized job and a real purge.
    // The server has no clients; image publication and the release catalog are local stubs.
    const open = () => Site.open(join(dir, 'hub'), { nomad: { address } });
    const custom = `0.0.0-local.${randomUUID()}`;
    let declared = '0.0.4-dev';
    const services = {
      store: { load: (driverId, version) => ({ record: { driverId, version,
        ...(version === custom && { origin: 'customer', softwareVersion: declared }),
        image: { platforms: ['linux/amd64'], digest: `sha256:${'1'.repeat(64)}` } },
      configuration: { inputs: [{ name: 'advertisedName', env: 'DRIVER_DEVICE_LABEL', type: 'string',
        default: 'External Driver API Example' }] } }), archivePath: () => '' }, images: { publish: async () => {} }
    };
    let hub = Deployments.forSite(await open(), services);
    const id = randomUUID();
    await hub.stage({ driverId: 'probe', version: '1.0.0', label: 'Persistent probe' }, false, id);
    assert.equal((await hub.status(id)).runtimeState, 'present');
    assert.equal((await hub.status(id)).settings.advertisedName, 'Persistent probe');
    const jobId = `driverhub-${id}`;
    const change = async (action, version) => hub.change(id, action, {
      revision: (await nomad.get(jobId)).JobModifyIndex, version
    });
    await change('update', custom);
    assert.equal((await nomad.list()).find(job => job.ID === jobId).Name,
      `Persistent probe (0.0.4-dev, build ${custom.slice(12, 20)})`);
    // Additional metadata becomes available for a release that is already deployed.
    declared = '0.0.4-dev.1';
    await change('update', custom);
    assert.equal((await nomad.get(jobId)).Name, `Persistent probe (0.0.4-dev.1, build ${custom.slice(12, 20)})`);
    assert.equal((await change('update', custom)).unchanged, true);
    await change('rollback');
    assert.equal((await nomad.list()).find(job => job.ID === jobId).Name, 'Persistent probe (1.0.0)');
    await nomad.deregister(`driverhub-${id}`);
    hub = Deployments.forSite(await open(), services);
    const missing = await hub.status(id);
    assert.equal(missing.label, 'Persistent probe');
    assert.equal(missing.runtimeState, 'missing');
    await hub.recreate(id, missing.deviceRevision);
    assert.equal((await hub.status(id)).requested, 'stopped');
    const group = (await nomad.get(`driverhub-${id}`)).TaskGroups[0];
    assert.equal(group.Count, 0);
    assert.match(group.Tasks[0].Templates.find(t => t.Envvars).EmbeddedTmpl,
      /DRIVER_DEVICE_LABEL=.*"Persistent probe"/);
  } finally {
    agent.kill();
    await closed;
  }
});
