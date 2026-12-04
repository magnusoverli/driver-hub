import { expect } from './errors.js';
import { caPath, nodeEnv, resolveDeploymentInputs } from './deployment-inputs.js';
import { publicCaBundle } from './videoipath-trust.js';
import { softwareVersion } from './release.js';
import { standbyProtocols } from './settings.js';

const second = 1e9; // Nomad JSON durations are nanoseconds.

function bindings(configuration, settings, nodeId, jobId, profile) {
  const { fields, supplied, validation } = resolveDeploymentInputs(configuration, settings, nodeId, profile);
  const override = validation.errors.find(e => e.code === 'site_input_override');
  expect(!override, 'Omit site-managed registration inputs or disable site inheritance', 422, 'site_input_override',
    { field: override?.field });
  expect(!validation.errors.some(e => e.code === 'identity_override'), 'Node ID must remain stable');
  expect(validation.valid, 'Invalid deployment settings', 422, 'invalid_settings', { fields: validation.errors });
  const templates = [];
  const volumes = [];
  if (profile?.caBundle) {
    const file = 'secrets/videoipath-ca.pem';
    templates.push({ DestPath: file, EmbeddedTmpl: publicCaBundle(profile.caBundle), Perms: '0444', ChangeMode: 'restart' });
    volumes.push(`${file}:${caPath}:ro`);
  }
  const envLines = [];
  for (const field of fields) {
    const value = Object.hasOwn(supplied, field.name) ? supplied[field.name] : field.default;
    if (value === undefined || field.env === nodeEnv) continue;
    let valueTemplate;
    const filter = field.env ? ' | toJSON' : '';
    if (field.secret) {
      // On its discovery pass consul-template returns nil while it registers
      // the Variable dependency. Only evaluate the required key once resolved.
      const scope = field.source === 'site' ? '/device/driver' : '';
      valueTemplate = `{{ with nomadVar "nomad/jobs/${jobId}${scope}" }}{{ .${value.secretRef}${filter} }}{{ end }}`;
    } else {
      valueTemplate = `{{ printf "%s" ${JSON.stringify(String(value))}${filter} }}`;
    }
    if (field.env) {
      envLines.push(`${field.env}=${valueTemplate}`);
    } else {
      const file = `secrets/input-${templates.length}`;
      templates.push({ DestPath: file, EmbeddedTmpl: valueTemplate, ChangeMode: 'restart', ErrMissingKey: true, Perms: '0444' });
      volumes.push(`${file}:${field.file}:ro`);
    }
  }
  if (envLines.length) {
    templates.push({
      DestPath: 'secrets/driver.env', EmbeddedTmpl: envLines.join('\n'), Envvars: true,
      ChangeMode: 'restart', ErrMissingKey: true, Perms: '0400'
    });
  }
  return { templates, volumes };
}

export function jobDisplayName(spec, label, record) {
  const device = label || `${spec.driverId} (${spec.nodeId.slice(0, 8)})`;
  const prefix = '0.0.0-local.';
  const declared = record?.origin === 'customer' && spec.version?.startsWith(prefix) &&
    softwareVersion(record.softwareVersion);
  const version = declared ? `${declared}, build ${spec.version.slice(prefix.length, prefix.length + 8)}` : spec.version;
  return `${device} (${version})`;
}

// `architectures`: the client architectures Hub's image service runs on. A driver is placed only
// there, so its machine has a copy of the image to pull. Empty or unset places it on any
// architecture the image has, for installations without image distribution.
export function createJob({ spec, previous, running, migrated, image, release, namespace, datacenters,
  architectures, label }) {
  const id = `driverhub-${spec.nodeId}`;
  const { templates, volumes } = bindings(release.configuration, spec.settings, spec.nodeId, id, spec.videoIPath);
  const offered = release.record.image.platforms.filter(p => p.startsWith('linux/')).map(p => p.split('/')[1]);
  expect(offered.length && offered.every(value => /^[a-z0-9]+$/.test(value)), 'No supported Linux image platform', 422);
  const arch = architectures?.length ? [...new Set(offered)].filter(value => architectures.includes(value)) : offered;
  expect(arch.length, `The release is built for ${offered.join(', ')}, but Hub's image service runs only on ` +
    `${architectures?.join(', ')} clients`, 422, 'no_image_service_architecture');
  const { controlHealth, deviceHealth } = release.configuration;
  const replicas = standbyProtocols.includes(release.configuration.standby) ? spec.settings.replicas ?? 1 : 1;
  const task = {
    Name: 'driver', Driver: 'docker', Config: { image, volumes, force_pull: false },
    Env: { [nodeEnv]: spec.nodeId }, Templates: templates,
    ...(replicas > 1 && { Identity: { Name: 'default', Env: true } }),
    // The stop signal and grace period drivers are written for: shut down within 5 seconds.
    Resources: { CPU: 500, MemoryMB: 256 }, KillSignal: 'SIGTERM', KillTimeout: 5 * second
  };
  const ports = [], checks = [];
  for (const [label, name, endpoint] of [
    ['control', 'driver-communication', controlHealth], ['device', 'device-connection', deviceHealth],
    ['standby', 'standby-ready', replicas > 1 && { port: controlHealth.port, path: '/standby' }]
  ]) {
    if (!endpoint) continue;
    let port = ports.find(p => p.To === endpoint.port);
    if (!port) {
      port = { Label: label, To: endpoint.port };
      ports.push(port);
    }
    checks.push({ Name: name, Type: 'http', Path: endpoint.path,
      ...(port !== ports[0] && { PortLabel: port.Label }), Interval: 10 * second, Timeout: 2 * second });
  }
  if (checks.length) {
    task.Config.ports = ports.map(p => p.Label);
    task.Services = [{
      Name: id, Provider: 'nomad', PortLabel: ports[0].Label, Checks: checks
    }];
  }
  return {
    ID: id, Name: jobDisplayName(spec, label, release.record),
    Namespace: namespace, Type: 'service', Datacenters: datacenters,
    Meta: {
      managed_by: 'driver-hub', hub_schema: '1', spec: JSON.stringify(spec), previous: JSON.stringify(previous),
      ...(replicas > 1 && { standby: release.configuration.standby }),
      migrated: String(migrated)
    },
    TaskGroups: [{
      Name: 'device', Count: running ? replicas : 0,
      Constraints: [
        ...(replicas > 1 ? [{ Operand: 'distinct_hosts', RTarget: 'true' }] : []),
        { LTarget: '${attr.kernel.name}', Operand: '=', RTarget: 'linux' },
        { LTarget: '${attr.cpu.arch}', Operand: 'regexp', RTarget: `^(${arch.join('|')})$` }
      ],
      Disconnect: { StopOnClientAfter: 30 * second, Reconcile: 'keep_replacement' },
      // Nomad's "checks" requires *all* checks to pass; owner and standby are mutually exclusive.
      Update: { MaxParallel: 1, Canary: 0, HealthCheck: replicas > 1 ? 'manual' : 'task_states', AutoRevert: false },
      Networks: ports.length ? [{ Mode: 'host', DynamicPorts: ports }] : [],
      Tasks: [task]
    }]
  };
}
