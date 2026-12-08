// One export for the authenticated HTTP endpoint and offline client generation.
import { eventActions, eventOutcomes, resultStates } from './events.js';
import { standbyProtocols } from './settings.js';

const str = { type: 'string' };
const bool = { type: 'boolean' };
const integer = { type: 'integer' };
const uuid = { type: 'string', format: 'uuid' };
const tokenMode = { enum: ['per-device', 'shared'], type: 'string' };
const secret = { type: 'string', writeOnly: true };
const distributionAddress = { type: ['string', 'null'],
  description: 'Optional Hub download host[:port]. Null uses the hostname used for setup or the Docker host route. DRIVER_HUB_DISTRIBUTION_ADDRESS takes precedence.' };
const date = { type: 'string', format: 'date-time' };
const asOf = { ...date, description: 'Hub time when this response was prepared, for measuring the age of observations.' };
const anyObject = { type: 'object', additionalProperties: true };
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const array = items => ({ type: 'array', items });
const values = (...items) => ({ type: 'string', enum: items });
const role = values('admin', 'viewer');
const browserRequest = { name: 'X-Driver-Hub-Request', in: 'header', required: true, schema: { const: '1' } };
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const identity = { driverId: str, version: str };
const settings = { type: 'object', additionalProperties: {
  oneOf: [str, integer, bool, object({ secretRef: str })]
} };
const deviceLabel = { type: ['string', 'null'], maxLength: 80,
  description: 'Operator-facing device name kept by Hub, not by Nomad. Null when unnamed.' };
const placementFailures = array(object({
  group: str, nodesEvaluated: integer, nodesFiltered: integer, nodesExhausted: integer,
  constraints: { type: 'object', additionalProperties: integer }, resources: { type: 'object', additionalProperties: integer }
}));
const allocation = object({ id: str, host: str, desired: str, status: str, jobVersion: integer, taskState: str, restarts: integer, lastEvent: str, logsUrl: str,
  startedAt: { ...date, description: 'When the driver task last started in this allocation.' },
  finishedAt: { ...date, description: 'When the driver task last stopped or failed in this allocation.' },
  description: { type: 'string', description: 'Nomad\'s summary of the allocation, such as "Failed tasks".' },
  events: { ...array(object({ type: str, message: str, time: date, exitCode: integer, failsTask: bool }, ['type'])),
    description: 'Recent driver task events from Nomad, oldest first.' } },
  ['id', 'desired', 'status']);
const readerSource = object({ lastReadAt: { ...date, description: 'Last successful Hub read of this source, not an upstream device timestamp.' }, reason: str }, []);
const readerSources = object({ reachability: readerSource, sync: readerSource, placement: readerSource, deviceStatus: readerSource }, []);
const observation = {
  communication: values('unknown', 'driver-reports-connected', 'check-failed'), approval: values('verified', 'not-added', 'unknown'),
  approvalEvidence: object({ reason: str, observedAt: date, endpoint: str, sources: readerSources, device: object({
    id: str, label: str, stateName: str, state: {}, connectivity: {}, alarms: {},
    syncSeverity: { type: 'integer', minimum: 0, maximum: 3 }, reachable: bool, inTopology: bool
  }, ['id']) }, ['reason']),
  communicationEvidence: object({ state: str, reason: str, allocationId: str, observedAt: date }, ['state', 'reason'])
};
const deviceState = {
  runningReplicas: { type: 'integer', minimum: 0, description: 'Current-version allocations Nomad wants running and reports running; independent of role.' },
  retiringAllocations: array(allocation),
  standbyReports: array(object({ allocationId: str, observedAt: date })),
  replicaCount: { type: 'integer', minimum: 0, maximum: 3, description: 'Requested allocation count for a coordinated driver.' },
  lostAllocations: { type: 'integer', minimum: 0, description: 'Retired allocations reported lost; their exit was not confirmed.' },
  readyStandbys: { type: 'integer', minimum: 0, description: 'Current allocations reporting passive readiness; independent of owner and exit confirmation.' },
  standbyAllocationIds: { ...array(str), description: 'Allocations confirmed passive by the same checks as readyStandbys.' },
  deviceConnection: object({ state: values('connected', 'disconnected', 'unknown'), observedAt: date,
    lastExchangeAt: date, detail: str }, ['state']),
  runtimeState: values('present', 'missing', 'unknown', 'conflict', 'other_target', 'access_denied'),
  runtimeObservedAt: date,
  deviceRevision: { ...integer, description: 'Hub device revision, independent of the Nomad job modify index.' },
  pendingDeletion: bool
};
const fieldErrors = array(object({ field: str, code: str }));
const fieldProperties = {
  name: str, type: values('string', 'integer', 'boolean'), required: bool,
  default: { type: ['string', 'integer', 'boolean'] }, env: str, file: str, secret: bool,
  minLength: integer, maxLength: integer, minimum: integer, maximum: integer,
  enum: array(str), url: object({ schemes: array(str), path: str, allowCredentials: bool,
    allowQuery: bool, allowFragment: bool }, ['schemes']),
  description: { type: 'string', maxLength: 1000, description: 'What the input is for, shown to operators.' }
};
const preview = { name: 'dryRun', in: 'query', schema: bool, description: 'Plan without publishing or registering a job.' };
const acquisition = [
  { name: 'Prefer', in: 'header', schema: values('respond-async') },
  { name: 'Idempotency-Key', in: 'header', schema: uuid, description: 'Client-chosen lowercase UUID for asynchronous requests.' }
];
const path = name => ({ name, in: 'path', required: true, schema: ['nodeId', 'id'].includes(name) ? uuid : str });
const releasePath = [path('driverId'), path('version')];
const revisionQuery = { name: 'revision', in: 'query', required: true, schema: integer,
  description: 'The revision the client reviewed; a different current revision is refused with 409.' };
const freshQuery = { name: 'fresh', in: 'query', required: false, schema: { type: 'boolean' },
  description: 'Check now instead of sharing a check made in the last few seconds.' };
const content = schema => ({ 'application/json': { schema } });
function endpoint(operationId, result, { parameters, body, async = false } = {}) {
  const responses = {
    200: { description: 'Success', content: content(result) },
    default: { description: 'Request failed', content: content(ref('Error')) }
  };
  if (async) responses[202] = { description: 'Track this operation at Location',
    headers: { Location: { schema: str } }, content: content(ref('Operation')) };
  return { operationId, parameters, requestBody: body && { required: true, content: content(body) }, responses };
}

const schemas = {
  Operator: object({ username: str, role, provider: str, mustChangePassword: bool }, ['username', 'role', 'provider']),
  LocalAccount: object({ username: str, role, enabled: bool }),
  ApiToken: object({ id: str, name: str, role, createdAt: date,
    createdBy: { type: ['string', 'null'], description: 'The operator who created it; null when created with a token.' } }),
  ImageDistribution: object({
    state: { ...values('not_configured', 'unavailable', 'starting', 'copying', 'ready', 'failing'),
      description: 'not_configured: no Nomad cluster. unavailable: this manager has no image service package. ' +
        'starting: no copy runs yet. copying: some copies still fetch images. failing: see reason or problems.' },
    reason: str, detail: str,
    source: { type: ['string', 'null'], description: 'Where the copies fetch images from the manager.' },
    images: { type: 'integer', description: 'Images the copies hold: every image staged at least once.' },
    running: { type: 'integer', description: 'Clients where the image service runs.' },
    upToDate: { type: 'integer', description: 'Of those, how many hold every image.' },
    problems: array(object({ host: { type: ['string', 'null'] }, status: str, event: { type: ['string', 'null'] } }))
  }, ['state', 'source', 'images', 'running', 'upToDate', 'problems']),
  EnvironmentSetting: object({ name: str, secret: bool,
    source: { ...values('environment', 'default', 'unset'),
      description: 'Set in the manager\'s environment, using the built-in default, or unset without a default.' },
    value: { type: ['string', 'null'], description: 'The value in effect. Always null for a secret.' } }),
  Site: object({ revision: integer,
    nomad: object({ address: { type: ['string', 'null'] },
      originalAddress: { type: 'string', description: 'Original API origin for same-cluster moves and host approvals.' },
      distributionAddress, namespace: str, datacenters: array(str), tokenConfigured: bool,
      plainHttp: { type: 'boolean', description: 'Credentials may go to this Nomad over plain HTTP: a trusted network.' }
    }, ['address', 'distributionAddress', 'namespace', 'datacenters', 'tokenConfigured', 'plainHttp']),
    deployment: object({
      nomadUiOrigin: { type: ['string', 'null'], description: 'Browser origin override for allocation log links. Null uses the Nomad cluster address.' },
      sharedWriters: { type: 'boolean',
        description: 'Other processes may edit Hub\'s Nomad jobs, so Hub never purges a job when a deployment is deleted.' } }),
    manager: object({ buildsEnabled: bool, timings: bool,
      buildsAvailable: { type: 'boolean', description: 'Whether this manager can run source builds at all.' } }),
    videoipath: object({ url: { type: ['string', 'null'] }, tokenMode, tokenConfigured: bool,
      inventoryReaderUsername: { type: ['string', 'null'] },
      assignments: array(object({ nodeId: uuid, tokenFingerprint: str })), availableTokens: { type: ['integer', 'null'] },
      pool: { ...array(object({ tokenFingerprint: str, nodeId: { type: ['string', 'null'], format: 'uuid' } })),
        description: 'Every per-device token by SHA-256 fingerprint, with the device it is reserved for, if any.' } })
  }),
  Error: object({ error: str, code: str, details: anyObject }, ['error', 'code']),
  Validation: object({ valid: bool, errors: fieldErrors }),
  Declaration: object({
    schemaVersion: { type: 'integer', enum: [1, 2, 3] }, standby: values(...standbyProtocols), nodeIdInput: str, videoIPathInputs: object({ url: str, token: str }, []), controlHealth: object({ port: integer, path: str }),
    deviceHealth: object({ port: integer, path: str }),
    inputs: array(object(fieldProperties, ['name', 'type', 'required']))
  }, ['schemaVersion', 'inputs']),
  DeployForm: object({ inheritsSite: bool, standby: values(...standbyProtocols), fields: array(object({
    ...fieldProperties, source: values('operator', 'site', 'identity'), secretRefPattern: str
  }, ['name', 'type', 'required', 'source'])), validation: ref('Validation') }, ['inheritsSite', 'fields', 'validation']),
  Release: object({
    record: object({
      ...identity, schemaVersion: { const: 1 }, displayName: str, softwareVersion: str, origin: values('customer', 'maintainer'),
      source: object({ commit: str, directory: str }, []), configuration: object({ file: str, sha256: str }),
      image: object({ digest: str, platforms: array(str), archive: str, archiveSha256: str })
    }, ['driverId', 'version', 'schemaVersion', 'displayName', 'configuration', 'image']),
    configuration: ref('Declaration')
  }),
  Operation: object({
    id: uuid, kind: values('build', 'retain'), target: object({ ...identity, commit: str }, []), startedAt: date, finishedAt: date,
    state: values('running', 'succeeded', 'failed', 'interrupted'),
    buildPhase: values('preparing', 'building', 'saving'),
    release: object({ ...identity, digest: str, softwareVersion: str }, ['driverId', 'version', 'digest']),
    failure: { allOf: [ref('Error'), object({ status: integer })] }
  }, ['id', 'kind', 'startedAt', 'state']),
  DeploymentEvent: object({
    id: uuid, at: date, nodeId: uuid, action: values(...eventActions), outcome: values(...eventOutcomes),
    actor: object({ kind: values('operator', 'token', 'admin-token', 'local'),
      name: { type: ['string', 'null'], description: 'The operator or API token name; null for the emergency token or a local manager.' } }),
    label: deviceLabel, driverId: str, version: str,
    code: { type: 'string', description: 'The error code of a change that failed or got no definite answer.' },
    revision: { type: 'integer', description: 'The Nomad job revision an accepted start, stop, restart, update, rollback, recreation or staging created.' },
    result: { ...object({
      state: values('pending', ...resultStates), at: date,
      detail: { type: 'string', description: 'applied: the client it runs on. failed: the task event that failed it, or "timeout" when it was not running 30 minutes later. superseded: "job_missing" when the job was purged.' }
    }, ['state']), description: 'What became of an accepted change in Nomad: pending until that job revision runs (applied), fails (failed) or a newer change replaces it first (superseded).' }
  }, ['id', 'at', 'nodeId', 'action', 'outcome', 'actor', 'label']),
  NomadClient: object({
    id: str, name: str, datacenter: str, status: values('initializing', 'ready', 'down', 'disconnected', 'unknown'),
    eligible: { ...bool, description: 'Nomad may place new allocations on this client.' }, draining: bool, version: str,
    inDatacenters: { ...bool, description: 'The client is in a datacenter Hub places drivers in.' },
    devices: { ...integer, description: 'Hub drivers running on this client.' },
    imageService: { type: ['string', 'null'], enum: ['running', 'pending', 'failed', 'lost', null],
      description: 'Hub\'s image service on this client; null when it is not placed there.' }
  }),
  Stage: object({ ...identity, nodeId: uuid, settings, inheritSite: bool, label: deviceLabel,
    saveOnly: { ...bool, description: 'Save the device bound to the configured target without submitting a job.' } }, ['driverId', 'version']),
  Preview: object({
    preview: { const: true }, requested: values('stopped', 'running'), image: str, currentRevision: integer,
    schedulable: bool, placementFailures, requiresExitConfirmation: bool
  }, ['preview', 'requested', 'image', 'currentRevision', 'schedulable', 'placementFailures']),
  Submission: object({ nodeId: uuid, revision: integer, deviceRevision: integer, evaluationId: str, image: str, replayed: bool, unchanged: bool }, ['nodeId', 'revision']),
  Deployment: object({
    ...identity, nodeId: uuid, label: deviceLabel, settings, revision: integer, image: str, requiresOriginalStopped: bool,
    inheritsSite: { type: 'boolean',
      description: 'Whether the deployment takes its VideoIPath target and token from the site, as saved at staging.' },
    previousVersion: { type: ['string', 'null'] }, binding: object({ address: str, namespace: str }),
    ...observation, ...deviceState, requested: values('stopped', 'running'),
    allocations: array(allocation), placementFailures, backupImageClient: str, asOf
  }, [...Object.keys(identity), 'nodeId', 'label', 'settings', 'revision', 'image', 'requiresOriginalStopped',
    'inheritsSite', 'previousVersion', ...Object.keys(observation), 'requested', 'allocations', 'asOf']),
  DeploymentSummary: object({
    namespace: str,
    ...identity, nodeId: uuid, label: deviceLabel, status: str, revision: integer, requiresOriginalStopped: bool, ...observation, ...deviceState,
    requested: { type: ['string', 'null'], enum: ['stopped', 'running', null],
      description: 'Null when Nomad could not report this deployment; see communicationEvidence.reason.' },
    placementFailures, allocation: { oneOf: [allocation, { type: 'null' }], description: 'Newest allocation Nomad wants running, if any.' }
  }, [...Object.keys(identity), 'nodeId', 'label', 'status', 'revision', 'requiresOriginalStopped', ...Object.keys(observation), 'requested', 'allocation'])
};
const submitted = { oneOf: [ref('Submission'), ref('Preview')] };
const nullable = s => ({ oneOf: [s, { type: 'null' }] });
const updateStatus = object({ installed: str, checked: nullable(integer), checkError: bool, managed: bool, ignored: str,
  updater: values('manual', 'unreachable', 'available', 'enabled'),
  candidate: nullable(object({ version: str, notes: str, readiness: values('ready', 'publishing', 'manual') })),
  operation: nullable(object({ phase: str, version: str, message: str }, ['phase', 'version'])) });
const updateAction = { parameters: [browserRequest], body: object({ version: str }) };
const paths = {
  '/build': { get: { ...endpoint('getRunningBuild', object({ version: str, revision: str })), security: [] } },
  '/hub-updates': { get: endpoint('getHubUpdate', updateStatus) },
  '/hub-updates/check': { post: endpoint('checkHubUpdate', updateStatus, { parameters: [browserRequest] }) },
  '/hub-updates/enable': { post: endpoint('enableHubUpdate', updateStatus, { parameters: [browserRequest] }) },
  '/hub-updates/start': { post: endpoint('startHubUpdate', object({ accepted: bool }), updateAction) },
  '/hub-updates/ignore': { post: endpoint('ignoreHubUpdate', object({ accepted: bool }), updateAction) },
  '/auth/login': { post: { ...endpoint('login', ref('Operator'), { parameters: [browserRequest],
    body: object({ username: str, password: secret }) }), security: [] } },
  '/auth/session': { get: { ...endpoint('getSession', ref('Operator')), security: [{ operatorSession: [] }] } },
  '/auth/logout': { post: { ...endpoint('logout', object({ signedOut: bool }), { parameters: [browserRequest] }), security: [] } },
  '/auth/password': { post: { ...endpoint('changeOwnPassword', { oneOf: [ref('Operator'), object({ signedOut: bool })],
    description: 'First-login changes return the operator with a fresh session cookie. Other changes sign out.' }, { parameters: [browserRequest],
    body: object({ currentPassword: { ...secret, description: 'Required unless the session must change its default password.' },
      newPassword: secret }, ['newPassword']) }), security: [{ operatorSession: [] }] } },
  '/users': { get: endpoint('listLocalUsers', object({ users: array(ref('LocalAccount')) })),
    post: endpoint('createLocalUser', ref('LocalAccount'), { body: object({ username: str, role, password: secret }) }) },
  '/users/{username}': { patch: endpoint('updateLocalUser', ref('LocalAccount'), { parameters: [path('username')],
    body: object({ password: secret, role, enabled: bool }, []) }),
  delete: { ...endpoint('deleteLocalUser', object({ username: str, deleted: { const: true } }), {
    parameters: [path('username')] }), description: 'Ends the account\'s sessions. Refused for the last enabled ' +
    'administrator (409 last_admin) and for the signed-in operator\'s own account (409 own_account).' } },
  '/site': { get: endpoint('getSiteSettings', ref('Site')) },
  '/site/nomad': { put: endpoint('configureNomad', ref('Site'), { body: object({ revision: integer,
    address: str, distributionAddress, token: { type: ['string', 'null'], writeOnly: true }, namespace: str, datacenters: array(str),
    plainHttp: { type: 'boolean', description: 'Allow sending the token over plain HTTP. Only for trusted networks.' },
    sameCluster: { type: 'boolean', description: 'Edit the address of the existing cluster, retaining its credentials and device bindings.' },
    saveOnly: { type: 'boolean', description: 'Save without requiring a successful connection check. Transport and credential protections still apply.' }
  }, ['revision']) }) },
  '/site/videoipath': { put: endpoint('configureVideoIPath', ref('Site'), { body: object({
    revision: integer, address: str, tokenMode, token: secret, tokens: array(secret),
    inventoryReader: nullable(object({ username: str, password: secret }))
  }, ['revision', 'address']) }) },
  '/site/videoipath/check': { post: { ...endpoint('checkVideoIPathEndpoint', object({
    endpoint: str, state: values('auth_required', 'upgrade_required', 'not_found', 'unexpected', 'unreachable', 'tls_failed', 'timeout'),
    httpStatus: { type: ['integer', 'null'] }
  }), { parameters: [freshQuery] }), description: 'Check the saved external-driver route over HTTPS without credentials or a driver session. ' +
    'A check made in the last few seconds is shared unless fresh is true.' } },
  '/site/deployment': { put: endpoint('configureDeployment', ref('Site'), { body: object({ revision: integer,
    nomadUiOrigin: { type: ['string', 'null'] }, sharedWriters: bool
  }, ['revision']) }) },
  '/site/manager': { put: { ...endpoint('configureManager', ref('Site'), { body: object({ revision: integer,
    buildsEnabled: bool, timings: bool }, ['revision']) }),
  description: 'Turning builds on is refused with 409 builds_unavailable when the manager cannot build.' } },
  '/site/environment': { get: { ...endpoint('getManagerEnvironment', object({ settings: array(ref('EnvironmentSetting')) })),
    description: 'Startup settings the manager reads from its environment. They change only with a restart.' } },
  '/api-tokens': { get: endpoint('listApiTokens', object({ tokens: array(ref('ApiToken')) })),
    post: { ...endpoint('createApiToken', { allOf: [ref('ApiToken'), object({ token: { type: 'string',
      description: 'The bearer token. Returned only here; Hub keeps only its hash.' } })] }, {
      body: object({ name: str, role }) }), description: 'Refused with 409 token_name_taken for a name already in use.' } },
  '/api-tokens/{tokenId}': { delete: endpoint('deleteApiToken', object({ id: str, deleted: { const: true } }), {
    parameters: [path('tokenId')] }) },
  '/site/videoipath/tokens/{fingerprint}': { delete: { ...endpoint('removeVideoIPathToken', ref('Site'), {
    parameters: [path('fingerprint'), revisionQuery] }), description: 'Removes a per-device token from the pool: ' +
    'an unused one, or one reserved for a device whose deployment no longer exists (otherwise 409 token_in_use). ' +
    'Revoke the token in VideoIPath separately.' } },
  '/openapi.json': { get: endpoint('getContract', anyObject) },
  '/capabilities': { get: endpoint('getCapabilities', object({
    apiVersion: str, access: values('admin', 'viewer'), buildsEnabled: bool, asyncAcquisition: bool,
    siteSetupEnabled: bool, videoIPathConfigured: bool, nomadConfigured: bool,
    sharedWriters: { type: 'boolean', description: 'Hub never purges Nomad jobs, so deployments cannot be deleted.' }
  })) },
  '/integrations/images': { get: { ...endpoint('getImageDistribution', ref('ImageDistribution')),
    description: 'The image service Hub runs on every eligible Nomad client, from which drivers pull their images.' } },
  '/integrations/videoipath': { get: endpoint('getVideoIPathStatus', object({
    state: values('not_configured', 'unverified', 'auth_required', 'upgrade_required', 'not_found', 'unexpected', 'unreachable', 'tls_failed', 'timeout'),
    readerConfigured: bool, observedAt: date, asOf, httpStatus: { type: ['integer', 'null'] },
    reader: { ...object({ state: values('reading', 'partial', 'failing', 'unknown'), sources: readerSources, reason: str, observedAt: date }, ['state']),
      description: 'Whether the saved status reader can read VideoIPath. Absent when no reader is saved. ' +
        'A failure applies to every device, so device status is unknown until it is fixed.' }
  }, ['state', 'readerConfigured']), { parameters: [{ ...freshQuery,
    description: 'Administrators only: read VideoIPath now instead of returning a reading from the last few seconds.' }] }) },
  '/integrations/nomad/clients': { get: { ...endpoint('listNomadClients', object({
    clients: array(ref('NomadClient')),
    reason: { ...values('access_denied'), description: 'Hub\'s Nomad token cannot read nodes, so no clients are listed.' }
  }, ['clients'])), description: 'The Nomad cluster\'s clients, with the Hub drivers and image service on each. Needs node read access.' } },
  '/integrations/nomad': { get: endpoint('getNomadConnection', object({
    state: values('not_configured', 'no_leader', 'connected'), namespace: str
  })) },
  '/events': { get: { ...endpoint('listDeploymentEvents', object({ events: array(ref('DeploymentEvent')) }), {
    parameters: [{ name: 'nodeId', in: 'query', schema: uuid }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 999 } }] }),
  description: 'Lifecycle changes to devices, newest first: who made them and with what result. Never contains settings.' } },
  '/operations': { get: endpoint('listOperations', object({ operations: array(ref('Operation')) })) },
  '/operations/{id}': { get: endpoint('getOperation', ref('Operation'), { parameters: [path('id')] }) },
  '/releases': { get: endpoint('listReleases', object({ releases: array(object({ ...identity, prerelease: bool, displayName: str },
    ['driverId', 'version', 'prerelease'])) }),
    { parameters: [{ name: 'prerelease', in: 'query', schema: bool }] }) },
  '/retained': { get: endpoint('listRetained', object({ releases: array(object({
    ...identity, displayName: str, digest: str, origin: str, softwareVersion: str
  }, ['driverId', 'version', 'displayName', 'digest', 'origin'])) })) },
  '/updates': { get: endpoint('listUpdates', object({ updates: array(object({ ...identity, nodeId: uuid, availableVersion: str })) })) },
  '/builds': { post: endpoint('buildDriver', ref('Release'), {
    async: true, parameters: acquisition, body: { oneOf: [
      object({ driverId: str, commit: str, directory: str, platform: str, configuration: ref('Declaration') }, ['driverId', 'commit', 'directory']),
      object({ driverId: str, sourceZip: { type: 'string', format: 'byte' }, platform: str, configuration: ref('Declaration') }, ['driverId', 'sourceZip'])
    ] }
  }) },
  '/deployments': {
    get: endpoint('listDeployments', object({ deployments: array(ref('DeploymentSummary')), asOf })),
    post: endpoint('stageDeployment', submitted, { parameters: [preview, { name: 'Idempotency-Key', in: 'header',
      schema: uuid, description: 'For a new device only: use this random UUID as its nodeId and safely retry staging.' }], body: ref('Stage') })
  },
  '/deployments/directory': { get: endpoint('listDeviceDirectory', object({ devices: array(object({
    ...identity, nodeId: uuid, label: deviceLabel
  })) })) },
  '/deployments/{nodeId}/rollout': { get: endpoint('getCurrentRollout', object({ rollout: { oneOf: [
    object({ id: str, status: str, jobVersion: integer }), { type: 'null' }
  ] } }), { parameters: [path('nodeId')] }) },
  '/deployments/{nodeId}': { get: endpoint('getDeployment', ref('Deployment'), { parameters: [path('nodeId')] }),
    delete: { ...endpoint('deleteDeployment', object({ nodeId: uuid, deleted: { const: true },
      registrationVariable: { ...values('removed', 'none', 'failed'),
        description: 'The registration Variable Hub wrote for a site-connected device.' } }), {
      parameters: [path('nodeId'), revisionQuery] }), description: 'Purges the stopped deployment\'s Nomad job and ' +
      'history and its Hub label (409 deployment_running while it is requested to run). The device\'s own secrets ' +
      'Variable and any reserved VideoIPath token stay until removed separately.' } },
  '/deployments/{nodeId}/label': { put: endpoint('labelDeployment', object({ nodeId: uuid, label: deviceLabel }), {
    parameters: [path('nodeId')], body: object({ label: deviceLabel })
  }) },
  '/deployments/{nodeId}/recreate': { post: endpoint('recreateStoppedJob', submitted, {
    parameters: [path('nodeId'), preview], body: object({ deviceRevision: integer }) }) },
  '/deployments/{nodeId}/secret': { put: endpoint('supplyDeviceSecret', object({ nodeId: uuid, saved: bool }), {
    parameters: [path('nodeId')], body: object({ deviceRevision: integer, key: str, value: secret }) }) },
  '/deployments/{nodeId}/logs': { get: endpoint('readDriverLogTail', object({ text: str }), {
    parameters: [path('nodeId'), { name: 'allocationId', in: 'query', required: true, schema: uuid },
      { name: 'stream', in: 'query', required: true, schema: values('stdout', 'stderr') }] }) },
  '/deployments/{nodeId}/history': { get: endpoint('getDeploymentHistory', object({ history: array(object({
    ...identity, jobVersion: integer, revision: integer, image: str, requested: values('running', 'stopped')
  })) }), { parameters: [path('nodeId')] }) },
  '/deployments/{nodeId}/evaluations': { get: endpoint('listEvaluations', object({ evaluations: array(object({
    id: str, status: str, revision: integer, trigger: str, placementFailures: schemas.Preview.properties.placementFailures
  })) }), { parameters: [path('nodeId')] }) }
};
for (const [collection, label] of [['releases', 'Published'], ['retained', 'Retained']]) {
  const resource = `/${collection}/{driverId}/{version}`;
  paths[resource] = { get: endpoint(`get${label}Release`, ref('Release'), { parameters: releasePath }) };
  paths[`${resource}/validate`] = { post: endpoint(`validate${label}Settings`, ref('Validation'), { parameters: releasePath, body: settings }) };
  paths[`${resource}/deploy-form`] = { post: endpoint(`get${label}DeployForm`, ref('DeployForm'), {
    parameters: releasePath, body: object({ inheritSite: bool, nodeId: uuid, settings }, [])
  }) };
}
paths['/retained/{driverId}/{version}'].put = endpoint('retainRelease', ref('Release'), { async: true, parameters: [...releasePath, ...acquisition] });
paths['/retained/{driverId}/{version}'].delete = { ...endpoint('removeRetainedRelease', object({ ...identity,
  removed: { const: true }, image: values('removed', 'none') }), { parameters: releasePath }),
description: 'Removes the retained release and its verified image. Refused with 409 release_in_use, listing ' +
  'deployments in details.deployments, while a deployment in the configured namespace runs it or keeps it for rollback.' };
const imported = endpoint('importLocalRelease', ref('Release'), { parameters: releasePath });
imported.description = 'Administrator only. Verify and retain a local OCI release without publishing or deploying it. Identical retries are idempotent.';
imported.requestBody = { required: true, content: { 'multipart/form-data': {
  schema: object({ metadata: object({ displayName: str, source: object({ commit: str, directory: str }, []),
    configuration: ref('Declaration') }, []), image: { type: 'string', format: 'binary', description: 'Gzipped OCI image-layout tar, up to 2 GiB.' } }, ['image']),
  encoding: { metadata: { contentType: 'application/json' }, image: { contentType: 'application/gzip' } }
} } };
for (const [status, description] of [[200, 'Already retained with identical content'], [201, 'New release retained']]) {
  imported.responses[status] = { description, headers: { Location: { schema: str } }, content: content(ref('Release')) };
}
paths['/imports/{driverId}/{version}'] = { put: imported };
for (const action of ['start', 'stop', 'restart', 'update', 'rollback']) {
  const properties = { revision: integer, deviceRevision: integer };
  if (action === 'start') properties.originalStopped = bool;
  if (action === 'update' || action === 'rollback') properties.replicasStopped = {
    ...bool, description: 'Operator independently confirmed that all old driver processes exited before a standby-mode change.'
  };
  if (action === 'update') Object.assign(properties, { version: str, settings, strategy: {
    ...values('prewarm', 'direct'), default: 'prewarm',
    description: 'For running version changes, prepare the target image on another eligible Nomad client before stopping the driver. Direct uses the ordinary Nomad update.'
  } });
  paths[`/deployments/{nodeId}/${action}`] = { post: endpoint(`${action}Deployment`, submitted, {
    parameters: [path('nodeId'), preview], body: object(properties, action === 'update' ? ['revision', 'version'] : ['revision'])
  }) };
}

export const apiContract = {
  openapi: '3.1.0', info: { title: 'Driver Hub management API', version: '1.0.0' },
  servers: [{ url: '/api/v1' }], security: [{ adminBearer: [] }, { operatorSession: [] }], paths,
  components: { securitySchemes: { adminBearer: { type: 'http', scheme: 'bearer',
    description: 'An API token created by an administrator, or the emergency DRIVER_HUB_ADMIN_TOKEN.' },
    operatorSession: { type: 'apiKey', in: 'cookie', name: '__Host-driverhub_session',
      description: 'Sign in via /auth/login. Include X-Driver-Hub-Request: 1 on all non-GET session requests.' } }, schemas }
};

// Service tokens do not need this header; cookie-authenticated clients do.
for (const methods of Object.values(paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    if (method === 'get' || operation.parameters?.some(p => p.name === browserRequest.name)) continue;
    operation.parameters = [...(operation.parameters ?? []), { ...browserRequest, required: false,
      description: 'Required when using an operator session cookie.' }];
  }
}
