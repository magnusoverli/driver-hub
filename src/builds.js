import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { expect, RequestError } from './errors.js';
import { checkDeclaration } from './settings.js';
import { parseTag, readRecord, softwareVersion } from './release.js';
import { GitHubReleases } from './github.js';
import { unpackSource } from './source-zip.js';

const repository = 'VideoIPath/VideoIPath_External_Drivers';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function sourceVersion(context) {
  const path = join(context, 'VERSION');
  const file = await stat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (file?.isFile() && file.size <= 1024) return softwareVersion(await readFile(path, 'utf8'));
}

export function buildOci(context, workspace, platform) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', [
      'buildx', 'build', '--platform', platform, '--provenance=false', '--sbom=false',
      '--output', 'type=oci,dest=image.tar', '--metadata-file', 'metadata.json', context
    ], { cwd: workspace, stdio: 'ignore', timeout: 30 * 60 * 1000, windowsHide: true });
    child.on('error', () => reject(new RequestError(503, 'Docker Buildx is unavailable')));
    child.on('close', code => code === 0 ? resolve() : reject(new RequestError(422, 'Buildx failed to build this driver')));
  });
}

// Query the selected BuildKit worker, not the host Docker engine. A remote builder needs
// no engine socket. Filter to a nonexistent cache entry so large caches aren't enumerated.
export function buildxAvailable() {
  return new Promise(resolve => {
    const child = spawn('docker', ['buildx', 'du', '--filter', 'id=driverhub-availability-probe'],
      { stdio: 'ignore', timeout: 15 * 1000, windowsHide: true });
    child.on('error', () => resolve(false));
    child.on('close', code => resolve(code === 0));
  });
}

export class Builds {
  constructor(store, build = buildOci, source = new GitHubReleases()) {
    this.store = store;
    this.build = build;
    this.source = source;
    this.busy = false;
  }

  async create(input, reportPhase) {
    expect(!this.busy, 'A source build is already running', 409);
    const { commit, directory, driverId, platform = 'linux/amd64' } = input;
    const version = `0.0.0-local.${randomUUID()}`;
    const identity = parseTag(`drivers/${driverId}/v${version}`);
    expect(identity && identity.driverId === driverId, 'Invalid driver ID');
    const uploaded = input.sourceZip !== undefined;
    if (uploaded) expect(commit === undefined && directory === undefined, 'Choose ZIP or Git source');
    else {
      expect(typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit), 'Specify a full upstream Git commit');
      expect(typeof directory === 'string' && /^(Drivers|examples)(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+$/.test(directory),
        'Expected a driver directory under Drivers or examples');
    }
    expect(['linux/amd64', 'linux/arm64'].includes(platform), 'Unsupported build platform');
    this.busy = true;
    let workspace;
    try {
      reportPhase?.('preparing');
      workspace = await mkdtemp(join(tmpdir(), 'driverhub-build-'));
      const context = uploaded ? await unpackSource(input.sourceZip, join(workspace, 'source'))
        : `https://github.com/${repository}.git#${commit}:${directory}`;
      const declaration = input.configuration ?? (uploaded
        ? await readFile(join(context, 'driver-config.json'), 'utf8').then(JSON.parse).catch(() => {
          throw new RequestError(422, 'Include a valid driver-config.json beside the Dockerfile');
        }) : await this.source.sourceConfig(commit, directory));
      expect(declaration, 'No configuration declaration at that revision; supply configuration explicitly', 422);
      const configuration = checkDeclaration(declaration);
      reportPhase?.('building');
      await this.build(context, workspace, platform);
      reportPhase?.('saving');
      const meta = JSON.parse(await readFile(join(workspace, 'metadata.json'), 'utf8'));
      const archive = join(workspace, 'image.tar.gz');
      await pipeline(createReadStream(join(workspace, 'image.tar')), createGzip(), createWriteStream(archive));
      const digest = createHash('sha256');
      for await (const chunk of createReadStream(archive)) digest.update(chunk);
      const configBytes = Buffer.from(JSON.stringify(configuration));
      const manifestBytes = Buffer.from(JSON.stringify({
        schemaVersion: 1, driverId, displayName: driverId, version, origin: 'customer',
        softwareVersion: uploaded ? await sourceVersion(context) : undefined,
        source: uploaded ? { archiveSha256: sha(Buffer.from(input.sourceZip, 'base64')) } : { commit, directory },
        configuration: { file: 'driver-config.json', sha256: sha(configBytes) },
        image: { digest: meta['containerimage.digest'], platforms: [platform],
          archive: 'image.oci.tar.gz', archiveSha256: digest.digest('hex') }
      }));
      const record = readRecord(manifestBytes, identity);
      const saved = await this.store.save({ detail: { record, configuration }, manifestBytes, configBytes }, createReadStream(archive));
      if (!saved.record.softwareVersion) {
        const label = await this.store.buildSoftwareVersion(saved.record);
        if (label) return { ...saved, record: { ...saved.record, softwareVersion: label } };
      }
      return saved;
    } finally {
      this.busy = false;
      if (workspace) await rm(workspace, { recursive: true, force: true });
    }
  }
}
