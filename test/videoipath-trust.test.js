import assert from 'node:assert/strict';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import test from 'node:test';
import { Deployments } from '../src/deployments.js';
import { deployForm } from '../src/deployment-inputs.js';
import { publicCaBundle, withSiteTrust } from '../src/videoipath-trust.js';

const url = 'wss://vip.example/x-driver/v1';
const profile = { id: 'test_site', mode: 'shared', url };
const release = { configuration: { inputs: [
  { name: 'caBundle', env: 'VIDEOIPATH_CA_BUNDLE', type: 'string', required: false }
] }, record: { driverId: 'rust-example', version: '0.4.0',
  image: { digest: `sha256:${'a'.repeat(64)}`, platforms: ['linux/amd64'] } } };

test('stage, rotate at the same version and roll back allocation trust without copying manager paths or tokens', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hub-ca-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'site.pem');
  const [first, second] = rootCertificates.slice(-2).map(s => new X509Certificate(s).toString());
  await writeFile(file, first);
  const env = { DRIVER_HUB_VIDEOIPATH_CA_FILE: file, DRIVER_HUB_VIDEOIPATH_CA_ENDPOINT: url };
  for (const [name, value] of Object.entries(env)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
  const jobs = new Map();
  const { DeploymentJournal } = await import('../src/deployment-journal.js');
  const site = { journal: await DeploymentJournal.open(join(dir, 'devices')), checkAvailable() {}, claim: () => 'test-credential' };
  const nomad = { address: 'https://nomad.test', namespace: 'default', get: id => jobs.get(id),
    ensureRegistrationToken: () => 1, async submit(job, rev, provision) {
      await provision();
      jobs.set(job.ID, { ...job, JobModifyIndex: rev + 1 });
      return { revision: rev + 1 };
    } };
  const deployments = new Deployments({ profile, site, nomad, registry: 'registry.test',
    store: { load: (_driverId, version) => ({ ...release, record: { ...release.record, version } }), archivePath() {} },
    images: { publish() {} } });
  const nodeId = randomUUID();
  const stage = (id = nodeId) => deployments.stage({ driverId: 'rust-example', version: '0.4.0' }, false, id);
  const job = () => jobs.get(`driverhub-${nodeId}`);
  const pem = job => job.TaskGroups[0].Tasks[0].Templates.find(t => t.DestPath === 'secrets/videoipath-ca.pem');

  await stage();
  const task = job().TaskGroups[0].Tasks[0];
  const cert = pem(job());
  assert.equal(cert.EmbeddedTmpl, first);
  assert.equal(cert.Perms, '0444');
  const mount = task.Config.volumes.find(v => v.startsWith(`${cert.DestPath}:`));
  const [, path, mode] = mount.split(':');
  assert.equal(mode, 'ro');
  const envTemplate = task.Templates.find(t => t.Envvars).EmbeddedTmpl;
  assert.ok(envTemplate.split('\n').find(v => v.startsWith('VIDEOIPATH_CA_BUNDLE=')).includes(JSON.stringify(path)));
  assert.ok(!JSON.stringify(job()).includes(file));
  assert.ok(!JSON.stringify(job()).includes('test-credential'));
  assert.equal(deployForm(release.configuration, {}, await withSiteTrust(profile)).fields[0].source, 'site');

  await writeFile(file, second);
  await deployments.change(nodeId, 'start', { revision: 1 });
  assert.equal(pem(job()).EmbeddedTmpl, first);
  await deployments.change(nodeId, 'update', { revision: 2, version: '0.4.0' });
  assert.equal(pem(job()).EmbeddedTmpl, second);
  await deployments.change(nodeId, 'rollback', { revision: 3 });
  assert.equal(pem(job()).EmbeddedTmpl, first);

  deployments.profile = { ...profile, url: 'wss://other.example/x-driver/v1' };
  const other = randomUUID();
  await stage(other);
  const serialized = JSON.stringify(jobs.get(`driverhub-${other}`));
  assert.ok(!/BEGIN CERTIFICATE|VIDEOIPATH_CA_BUNDLE/.test(serialized));
  deployments.profile = profile;
  delete process.env.DRIVER_HUB_VIDEOIPATH_CA_FILE;
  delete process.env.DRIVER_HUB_VIDEOIPATH_CA_ENDPOINT;
  await deployments.change(nodeId, 'update', { revision: 4, version: '0.6.0', strategy: 'direct' });
  assert.equal(JSON.parse(job().Meta.spec).version, '0.6.0');
  assert.ok(pem(job())?.EmbeddedTmpl === first, 'upgrading without a manager CA must preserve the staged CA');
  assert.ok(job().TaskGroups[0].Tasks[0].Config.volumes.includes(mount));
  assert.equal(job().TaskGroups[0].Tasks[0].Templates.find(t => t.Envvars).EmbeddedTmpl, envTemplate);

  Object.assign(process.env, env);
  deployments.store.load = () => ({ ...release, configuration: { inputs: [] } });
  site.checkAvailable = () => assert.fail('must check compatibility before the token pool');
  await assert.rejects(stage(randomUUID()), { code: 'unsupported_site_trust' });
});

test('only designated CA PEM blocks enter a job', async () => {
  const cert = rootCertificates.at(-1);
  assert.equal(publicCaBundle(`${cert}\n${cert}`), new X509Certificate(cert).toString().repeat(2));
  for (const bad of ['', 'not PEM', cert + '\n-----BEGIN PRIVATE KEY-----\n', cert + '\n{{ env "TOKEN" }}',
    '-----BEGIN CERTIFICATE-----\nYQ==\n-----END CERTIFICATE-----']) {
    assert.throws(() => publicCaBundle(bad), { code: 'invalid_site_trust' });
  }
  assert.equal(await withSiteTrust(profile, { NODE_EXTRA_CA_CERTS: '/manager/all-roots.pem' }), profile);
  await assert.rejects(withSiteTrust(profile, { DRIVER_HUB_VIDEOIPATH_CA_ENDPOINT: url }), { code: 'invalid_site_trust' });
});

test('fresh deployments inherit the CA provisioned in persistent site data only for the exact WSS endpoint', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hub-site-trust-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { DRIVER_HUB_DATA_DIR: dir };
  const trust = join(dir, 'site', 'videoipath-trust');
  await mkdir(trust, { recursive: true });
  const cert = new X509Certificate(rootCertificates.at(-1)).toString();
  const file = join(trust, `${createHash('sha256').update(url).digest('hex')}.pem`);
  assert.equal(await withSiteTrust(profile, env), profile);
  await writeFile(file, cert);
  assert.equal((await withSiteTrust(profile, env)).caBundle, cert);
  for (const address of ['wss://other.example/x-driver/v1', 'wss://vip.example:444/x-driver/v1',
    'ws://vip.example/x-driver/v1', 'wss://vip.example/other']) {
    assert.equal((await withSiteTrust({ ...profile, url: address }, env)).caBundle, undefined);
  }
  await assert.rejects(withSiteTrust(profile, { ...env, DRIVER_HUB_VIDEOIPATH_CA_ENDPOINT: url,
    DRIVER_HUB_VIDEOIPATH_CA_FILE: join(dir, 'missing') }), { code: 'invalid_site_trust' });
  await writeFile(file, 'not a CA');
  await assert.rejects(withSiteTrust(profile, env), { code: 'invalid_site_trust' });
});
