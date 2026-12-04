import type { RetainedRelease } from '#lib/catalog/queries.js';
import {
	isBuild,
	precedenceVersion,
	releaseVersionLabel,
	type ReleaseVersion
} from '#lib/catalog/versions.js';
import { m } from '#lib/paraglide/messages.js';
import { readerReason } from '#lib/system/reader.js';
import { formatTimestamp } from '#lib/time/format.js';
import type { IndicatorTone } from '#lib/ui/indicator.js';
import { failureReason, failureText } from './failure';
import type { CommunicationEvidence, DeploymentSummary, UpdateSuggestion } from './queries';
import { statusPath, type Hop, type StatusInput } from './status-path';

/** One word for where a deployment stands, derived from its status path. */
export type Condition =
	/** Nomad could not report the deployment just now. */
	| 'unavailable'
	| 'stopped'
	| 'allocation-failed'
	/** Asked to run, but its allocation is not running (yet). */
	| 'starting'
	| 'check-failed'
	/** The driver's control check reports VideoIPath and the device connected. */
	| 'connected'
	/** Running, without evidence about control either way. */
	| 'running';

export function condition(input: StatusInput): Condition {
	if (input.runtimeState && input.runtimeState !== 'present') return 'unavailable';
	if (input.requested === null) return 'unavailable';
	const path = statusPath(input);
	if (path.requested === 'inactive') return 'stopped';
	if (path.allocation === 'failed') return 'allocation-failed';
	if (path.allocation === 'pending') return 'starting';
	if (path.control === 'failed') return 'check-failed';
	return path.control === 'verified' ? 'connected' : 'running';
}

/** Whether Nomad runs the driver: the run state shown in lists and headers. */
export type RunState = 'running' | 'starting' | 'failed' | 'stopped' | 'unknown';

export function runState(input: StatusInput): RunState {
	if (input.runtimeState && input.runtimeState !== 'present') return 'unknown';
	if (input.requested === null) return 'unknown';
	const allocation = input.allocation;
	if (allocation?.status === 'running') {
		if (allocation.taskState === 'pending') return 'starting';
		if (allocation.taskState === 'dead') return 'unknown';
		return 'running';
	}
	if (input.requested === 'stopped') return 'stopped';
	if ((input.runningReplicas ?? 0) > 0) return 'running';
	if (!allocation || allocation.status === 'pending') return 'starting';
	if (allocation.status === 'failed' || allocation.status === 'lost') return 'failed';
	return 'unknown';
}

/** The driver's own control check, separate from whether Nomad runs it. */
export type CheckState = 'passing' | 'failing' | 'none' | 'unknown' | 'inactive';

export function checkState(
	input: StatusInput & { communicationEvidence: CommunicationEvidence }
): CheckState {
	const path = statusPath(input);
	if (path.control === 'verified') return 'passing';
	if (path.control === 'failed') return 'failing';
	if (path.control === 'inactive') return 'inactive';
	return input.communicationEvidence.reason === 'no_control_check' ? 'none' : 'unknown';
}

/** Whether VideoIPath Inventory has a configured external-driver record for the node ID. */
export type InventoryState = 'listed' | 'missing' | 'unknown';

export function inventoryState(input: Pick<StatusInput, 'approval'>): InventoryState {
	return input.approval === 'verified'
		? 'listed'
		: input.approval === 'not-added'
			? 'missing'
			: 'unknown';
}

const runLabels: Record<RunState, () => string> = {
	running: m.state_running,
	starting: m.state_starting,
	failed: m.state_failed,
	stopped: m.state_stopped,
	unknown: m.state_unknown
};
const checkLabels: Record<CheckState, () => string> = {
	passing: m.check_passing,
	failing: m.check_failing,
	none: m.check_none,
	unknown: m.check_unknown,
	inactive: m.check_inactive
};
const inventoryLabels: Record<InventoryState, () => string> = {
	listed: m.inventory_listed,
	missing: m.inventory_missing,
	unknown: m.inventory_unknown
};

export const runStateLabel = (value: RunState) => runLabels[value]();
export function runtimeIssue(
	input: Pick<DeploymentSummary, 'runtimeState' | 'pendingDeletion'> & { runtimeExpired?: true }
) {
	if (input.pendingDeletion) return m.runtime_pending_delete();
	if (input.runtimeExpired) return m.runtime_expired();
	switch (input.runtimeState) {
		case 'missing':
			return m.runtime_missing();
		case 'other_target':
			return m.runtime_other_target();
		case 'access_denied':
			return m.runtime_namespace_denied();
		case 'conflict':
			return m.runtime_conflict();
		case 'unknown':
			return m.runtime_unknown();
		default:
			return null;
	}
}
export const checkStateLabel = (value: CheckState) => checkLabels[value]();
export const inventoryStateLabel = (value: InventoryState) => inventoryLabels[value]();

type IntegrationInput = Pick<DeploymentSummary, 'approval' | 'approvalEvidence'>;

/** Inventory membership and Inspect health do not establish map placement. */
export function topologyMembership(row: IntegrationInput): boolean | undefined {
	return row.approval === 'verified' ? row.approvalEvidence.device?.inTopology : undefined;
}

export function integrationStage(row: IntegrationInput): string {
	if (row.approval !== 'verified') return inventoryStateLabel(inventoryState(row));
	return topologyMembership(row) ? m.integration_in_topology() : m.inventory_listed();
}

/** Only Inspect's reachability observation for the matched device establishes connectivity here. */
export function videoIPathConnectivity(row: IntegrationInput): {
	label: string;
	tone: IndicatorTone;
} {
	const reachable =
		row.approval === 'verified' ? row.approvalEvidence.device?.reachable : undefined;
	if (reachable === true) return { label: m.integration_reachable(), tone: 'ok' };
	if (reachable === false) return { label: m.integration_unreachable(), tone: 'fail' };
	return { label: m.state_unknown(), tone: 'neutral' };
}

export function topologySyncIssue(sync?: number) {
	if (sync === 0) return m.attention_no_driver();
	if (sync === 3) return m.attention_out_of_sync();
}

export function deviceContact(row: Pick<DeploymentSummary, 'deviceConnection'>): {
	label: string;
	tone: IndicatorTone;
} {
	switch (row.deviceConnection?.state) {
		case 'connected':
			return { label: m.contact_connected(), tone: 'ok' };
		case 'disconnected':
			return { label: m.contact_disconnected(), tone: 'fail' };
		case 'unknown':
			return { label: m.contact_no_result(), tone: 'neutral' };
		default:
			return { label: m.contact_not_reported(), tone: 'muted' };
	}
}

type IssueInput = StatusInput & { runtimeExpired?: true } & Pick<
		DeploymentSummary,
		| 'placementFailures'
		| 'deviceConnection'
		| 'communicationEvidence'
		| 'runtimeObservedAt'
		| 'pendingDeletion'
	>;
export type IssueEvidence = 'allocations' | 'evaluations' | 'status' | 'videoipath' | 'events';
export function evidenceTab(evidence: IssueEvidence) {
	return evidence === 'status' || evidence === 'videoipath' ? 'overview' : evidence;
}
type DeviceIssue = {
	reason: string;
	source: string;
	at?: string;
	rank: 0 | 1 | 2;
	evidence: IssueEvidence;
};

/** Ordered by operator priority. A device is counted once, however many observations explain it. */
export function deviceIssues(row: IssueInput): DeviceIssue[] {
	const issues: DeviceIssue[] = [];
	const allocation = row.allocation;
	const run = runState(row);
	const event = failureReason(allocation);
	if (run === 'failed' || (run === 'starting' && event && (allocation?.restarts ?? 0) > 0)) {
		issues.push({
			source: 'Nomad',
			reason: event
				? failureText(event)
				: allocation?.description || m.condition_allocation_failed(),
			at: event?.time ?? row.runtimeObservedAt,
			rank: 0,
			evidence: 'allocations'
		});
	}
	for (const blocked of run === 'starting' ? (row.placementFailures ?? []) : []) {
		const reason = [
			m.placement_summary({
				group: blocked.group,
				evaluated: blocked.nodesEvaluated,
				filtered: blocked.nodesFiltered,
				exhausted: blocked.nodesExhausted
			}),
			...Object.keys(blocked.resources),
			...Object.keys(blocked.constraints)
		].join(' · ');
		issues.push({
			source: 'Nomad',
			reason: m.attention_blocked({ detail: reason }),
			at: row.runtimeObservedAt,
			rank: 0,
			evidence: 'evaluations'
		});
	}
	if (row.deviceConnection?.state === 'disconnected') {
		issues.push({
			source: m.contact_source(),
			reason: [m.attention_device_disconnected(), row.deviceConnection.detail]
				.filter(Boolean)
				.join(': '),
			at: row.deviceConnection.observedAt,
			rank: 0,
			evidence: 'status'
		});
	}
	const device = row.approval === 'verified' ? row.approvalEvidence.device : undefined;
	const vip = {
		source: 'VideoIPath',
		at: row.approvalEvidence.observedAt,
		evidence: 'videoipath'
	} as const;
	if (run !== 'stopped' && device) {
		if (device.reachable === false)
			issues.push({ ...vip, reason: m.attention_unreachable(), rank: 0 });
		const state = device.stateName;
		if (state && ['nocontact', 'error'].includes(state.toLowerCase().replace(/[-_ ]/g, '')))
			issues.push({ ...vip, reason: m.attention_device_state({ state }), rank: 0 });
	}
	if (checkState(row) === 'failing') {
		issues.push({
			source: 'Nomad',
			reason: m.condition_check_failed(),
			at: row.communicationEvidence.observedAt,
			rank: 0,
			evidence: 'status'
		});
	}
	const sync = topologySyncIssue(device?.syncSeverity);
	if (sync) issues.push({ ...vip, reason: sync, rank: 1 });
	if (row.pendingDeletion)
		issues.push({
			source: 'Driver Hub',
			reason: m.runtime_pending_delete(),
			rank: 2,
			evidence: 'events'
		});
	const issue = runtimeIssue({
		runtimeState: row.runtimeState,
		runtimeExpired: row.runtimeExpired
	});
	if (run === 'unknown' || issue)
		issues.push({
			source: row.runtimeExpired ? 'Driver Hub' : 'Nomad',
			reason:
				row.runtimeState === 'unknown' && !row.runtimeExpired
					? m.attention_runtime_unknown()
					: (issue ?? m.attention_runtime_unknown()),
			at: row.runtimeObservedAt,
			rank: 2,
			evidence: 'status'
		});
	return issues;
}

const conditionLabels: Record<Condition, () => string> = {
	unavailable: m.condition_unavailable,
	stopped: m.condition_stopped,
	'allocation-failed': m.condition_allocation_failed,
	starting: m.condition_starting,
	'check-failed': m.condition_check_failed,
	connected: m.condition_connected,
	running: m.condition_running
};

export function conditionLabel(value: Condition): string {
	return conditionLabels[value]();
}

type Named = Pick<DeploymentSummary, 'label' | 'nodeId'>;

export function deviceName(deployment: Named): string {
	return deployment.label ?? m.deployment_unnamed();
}

/** The first block of a node UUID, enough to tell devices apart at a glance. */
export function shortId(id: string): string {
	return id.slice(0, 8);
}

/** The digest of a pinned image reference, which identifies its exact content. */
export function imageDigest(image: string): string {
	const at = image.lastIndexOf('@');
	return at === -1 ? image : image.slice(at + 1);
}

/** Abbreviates "sha256:<64 hex>" to its first 12 hex digits, as container tools do. */
export function shortDigest(digest: string): string {
	return digest.replace(/^(sha256:[0-9a-f]{12})[0-9a-f]+$/, '$1');
}

/** Named devices first, alphabetically, then unnamed ones by node ID; stable as status changes. */
export function sortByName<T extends Named>(rows: readonly T[]): T[] {
	const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
	return [...rows].sort((a, b) => {
		if (a.label !== null && b.label !== null) {
			return collator.compare(a.label, b.label) || a.nodeId.localeCompare(b.nodeId);
		}
		if (a.label !== b.label) return a.label === null ? 1 : -1;
		return a.nodeId.localeCompare(b.nodeId);
	});
}

export const DEPLOYMENT_FILTERS = [
	'all',
	'attention',
	'running',
	'starting',
	'failed',
	'stopped',
	'unknown',
	'updates'
] as const;
export type DeploymentFilter = (typeof DEPLOYMENT_FILTERS)[number];

/** Whether a device belongs in a filtered view; "updates" uses the device's update hints. */
export function matchesFilter(
	row: DeploymentSummary,
	filter: DeploymentFilter,
	updates: ReadonlyMap<string, UpdateHint> = new Map()
): boolean {
	switch (filter) {
		case 'updates':
			return updates.has(row.nodeId);
		case 'attention':
			return deviceIssues(row).length > 0;
		case 'running':
		case 'starting':
		case 'failed':
		case 'unknown':
		case 'stopped':
			return runState(row) === filter;
		default:
			return true;
	}
}

/** Matches the name, node ID, driver, version or host, ignoring case. */
export function matchesSearch(row: DeploymentSummary, query: string): boolean {
	const needle = query.trim().toLocaleLowerCase();
	if (!needle) return true;
	return [row.label, row.nodeId, row.driverId, row.version, row.allocation?.host].some((value) =>
		value?.toLocaleLowerCase().includes(needle)
	);
}

const evidenceReasons: Record<string, () => string> = {
	stopped: m.evidence_stopped,
	no_control_check: m.evidence_no_control_check,
	no_single_current_allocation: m.evidence_no_single_current_allocation,
	conflicting_active_reports: m.replica_conflict,
	check_unavailable: m.evidence_check_unavailable,
	no_observation: m.evidence_no_observation,
	stale_observation: m.evidence_stale_observation,
	check_pending: m.evidence_check_pending,
	status_unavailable: m.evidence_status_unavailable,
	job_unavailable: m.evidence_job_unavailable
};

/** Why Hub does or does not have evidence of control, in the operator's words. */
export function evidenceText(evidence: CommunicationEvidence): string {
	const time = evidence.observedAt ? formatTimestamp(evidence.observedAt) : undefined;
	if (evidence.state === 'driver-reports-connected') {
		return time ? m.evidence_connected_at({ time }) : m.evidence_connected();
	}
	if (evidence.state === 'check-failed') {
		return time ? m.evidence_failed_at({ time }) : m.evidence_failed();
	}
	return evidenceReasons[evidence.reason]?.() ?? m.evidence_other({ reason: evidence.reason });
}

type Version = { core: bigint[]; pre: string[] };

function parseVersion(value: string): Version {
	const [withoutBuild] = value.split('+', 1);
	const dash = withoutBuild.indexOf('-');
	const core = (dash === -1 ? withoutBuild : withoutBuild.slice(0, dash)).split('.');
	return {
		core: core.map((part) => (/^\d+$/.test(part) ? BigInt(part) : 0n)),
		pre: dash === -1 ? [] : withoutBuild.slice(dash + 1).split('.')
	};
}

/** Orders two SemVer versions by precedence: negative when a comes first. Ignores build metadata. */
export function compareVersions(a: string, b: string): number {
	const left = parseVersion(a);
	const right = parseVersion(b);
	for (let i = 0; i < Math.max(left.core.length, right.core.length); i++) {
		const difference = (left.core[i] ?? 0n) - (right.core[i] ?? 0n);
		if (difference !== 0n) return difference < 0n ? -1 : 1;
	}
	// A release without prerelease identifiers ranks above its prereleases.
	if (!left.pre.length || !right.pre.length) return right.pre.length - left.pre.length;
	for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
		const x = left.pre[i];
		const y = right.pre[i];
		if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
		if (x === y) continue;
		const numeric = /^\d+$/;
		if (numeric.test(x) && numeric.test(y)) return BigInt(x) < BigInt(y) ? -1 : 1;
		if (numeric.test(x) !== numeric.test(y)) return numeric.test(x) ? -1 : 1;
		return x < y ? -1 : 1;
	}
	return 0;
}

export interface UpdateTarget {
	version: string;
	softwareVersion?: string;
	label: string;
	/** "maintainer" for published releases, "customer" for site builds. */
	origin: string;
	newer: boolean;
	older: boolean;
}

export function releaseDifference(a: ReleaseVersion, b: ReleaseVersion) {
	const left = precedenceVersion(a),
		right = precedenceVersion(b);
	return left && right ? compareVersions(left, right) : undefined;
}

export function newestFirst(a: ReleaseVersion, b: ReleaseVersion) {
	const left = precedenceVersion(a),
		right = precedenceVersion(b);
	if (!left || !right) return Number(Boolean(right)) - Number(Boolean(left));
	// At equal precedence keep the published identity first, without suggesting
	// that switching between two builds of the same version is an upgrade.
	return compareVersions(right, left) || Number(isBuild(a.version)) - Number(isBuild(b.version));
}

/** All other retained identities remain selectable, even without comparable metadata. */
export function updateTargets(
	deployment: Pick<DeploymentSummary, 'driverId' | 'version'>,
	retained: readonly RetainedRelease[]
): UpdateTarget[] {
	const releases = retained.filter((release) => release.driverId === deployment.driverId);
	const current = releases.find((release) => release.version === deployment.version) ?? deployment;
	return releases
		.filter((release) => release.version !== deployment.version)
		.sort(newestFirst)
		.map((release) => {
			const difference = releaseDifference(release, current) ?? 0;
			return {
				version: release.version,
				softwareVersion: release.softwareVersion,
				label: releaseVersionLabel(release, releases),
				origin: release.origin,
				newer: difference > 0,
				older: difference < 0
			};
		});
}

type HopInput = StatusInput & { communicationEvidence: CommunicationEvidence };

/** One sentence per hop saying what Hub observed, for the detail view. */
export function hopExplanations(input: HopInput): Record<Hop, string> {
	const { requested, allocation, communicationEvidence } = input;
	const path = statusPath(input);
	const host = allocation?.host ?? m.hop_unknown_host();
	let allocationText: string;
	if (path.allocation === 'inactive') allocationText = m.hop_allocation_inactive();
	else if (path.allocation === 'unknown') allocationText = m.hop_allocation_unknown();
	else if (!allocation) allocationText = m.hop_allocation_unplaced();
	else if (path.allocation === 'verified') {
		allocationText = allocation.restarts
			? m.hop_allocation_running_restarts({ host, count: allocation.restarts })
			: m.hop_allocation_running({ host });
	} else if (path.allocation === 'failed') {
		allocationText = m.hop_allocation_failed({ host, status: allocation.status });
	} else allocationText = m.hop_allocation_waiting({ host, status: allocation.status });

	return {
		requested:
			requested === 'running'
				? m.hop_requested_running()
				: requested === 'stopped'
					? m.hop_requested_stopped()
					: m.hop_requested_unknown(),
		allocation: allocationText,
		control: evidenceText(communicationEvidence),
		approval:
			input.approval === 'verified'
				? m.inventory_match()
				: input.approval === 'not-added'
					? m.inventory_absent()
					: input.approvalEvidence?.reason === 'reader_not_configured'
						? m.hop_reader_missing()
						: m.hop_approval({
								reason: readerReason(input.approvalEvidence?.reason ?? 'unknown')
							})
	};
}

export const MAX_LABEL_LENGTH = 80;

/** Mirrors the manager's rule: 1–80 characters after trimming, without control characters. */
export function labelProblem(value: string): string | null {
	const label = value.trim();
	if (!label) return m.rename_error_empty();
	if ([...label].length > MAX_LABEL_LENGTH) return m.rename_error_long({ count: MAX_LABEL_LENGTH });
	if (/\p{Cc}/u.test(label)) return m.rename_error_control();
	return null;
}

/** The newest version a device could move to: retained here, or only published upstream. */
export type UpdateHint = { version: string; label?: string; retained: boolean };

export function preferredUpdate(ready: UpdateTarget | undefined, upstream?: string) {
	if (upstream && (!ready || (releaseDifference({ version: upstream }, ready) ?? 0) > 0))
		return upstream;
	return ready?.version;
}

/**
 * Per device, the newest version worth mentioning in the list. A retained newer version can be
 * deployed right away; a newer upstream version has to be downloaded first.
 */
export function updateHints(
	rows: readonly Pick<DeploymentSummary, 'nodeId' | 'driverId' | 'version'>[],
	suggestions: readonly UpdateSuggestion[],
	retained: readonly RetainedRelease[]
): Map<string, UpdateHint> {
	const published = new Map(suggestions.map((s) => [s.nodeId, s.availableVersion]));
	const hints = new Map<string, UpdateHint>();
	for (const row of rows) {
		const ready = updateTargets(row, retained).find((target) => target.newer);
		const upstream = published.get(row.nodeId);
		if (upstream && preferredUpdate(ready, upstream) === upstream) {
			hints.set(row.nodeId, {
				version: upstream,
				retained: retained.some(
					(release) => release.driverId === row.driverId && release.version === upstream
				)
			});
		} else if (ready) {
			hints.set(row.nodeId, {
				version: ready.version,
				retained: true,
				...(ready.label !== ready.version && { label: ready.label })
			});
		}
	}
	return hints;
}

/** The address query that restores a list view, such as "?q=meter&show=attention". */
export function filterQuery(search: string, filter: DeploymentFilter): string {
	const params = [] as string[];
	const query = search.trim();
	if (query) params.push(`q=${encodeURIComponent(query)}`);
	if (filter !== 'all') params.push(`show=${filter}`);
	return params.length ? `?${params.join('&')}` : '';
}
