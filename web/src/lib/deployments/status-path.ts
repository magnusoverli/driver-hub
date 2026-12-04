import type { Allocation, Deployment, DeploymentSummary } from './queries';

export type { DeploymentSummary };

/** The four facts between "Hub asked for it" and "the device is in service", in order. */
export const HOPS = ['requested', 'allocation', 'control', 'approval'] as const;
export type Hop = (typeof HOPS)[number];

export type HopState =
	/** Hub has evidence that this step holds right now. */
	| 'verified'
	| 'failed'
	/** Expected and in progress, such as an allocation Nomad has not placed yet. */
	| 'pending'
	/** Hub has no current evidence either way. Never shown as success. */
	| 'unknown'
	/** Not requested, for example because the deployment is stopped. */
	| 'inactive';

export type StatusPath = Record<Hop, HopState>;

/** A cached observation expires even when a subsequent poll fails. */
export const OBSERVATION_TTL_MS = 30_000;
export type Observations = Pick<
	Deployment,
	| 'communication'
	| 'communicationEvidence'
	| 'approval'
	| 'approvalEvidence'
	| 'runtimeState'
	| 'runtimeObservedAt'
	| 'deviceConnection'
	| 'readyStandbys'
	| 'standbyAllocationIds'
	| 'replicaCount'
	| 'standbyReports'
	| 'runningReplicas'
>;
export type TimedObservations = Observations & { observationClockOffset: number };

/** Pairs the Hub timestamp with this page's monotonic clock at receipt. */
export function observationClockOffset(asOf: string, receivedAt = performance.now()): number {
	return Date.parse(asOf) - receivedAt;
}

export function freshStatus<T extends Observations>(
	input: T,
	serverNow: number
): T & { runtimeExpired?: true } {
	const fresh = (at?: string) => {
		const age = serverNow - Date.parse(at ?? '');
		return age >= 0 && age < OBSERVATION_TTL_MS;
	};
	let result: T & { runtimeExpired?: true } = input;
	if (input.deviceConnection?.observedAt && !fresh(input.deviceConnection.observedAt)) {
		result = { ...result, deviceConnection: { state: 'unknown' } };
	}
	if (
		input.runtimeState &&
		input.runtimeState !== 'other_target' &&
		!fresh(input.runtimeObservedAt)
	)
		result = { ...result, runtimeState: 'unknown', runtimeExpired: true };
	if (input.approval !== 'unknown' && !fresh(input.approvalEvidence?.observedAt)) {
		result = {
			...result,
			approval: 'unknown',
			approvalEvidence: {
				observedAt: input.approvalEvidence?.observedAt,
				endpoint: input.approvalEvidence?.endpoint,
				reason: 'stale_observation'
			}
		};
	}
	if (
		(input.communication !== 'unknown' || input.communicationEvidence.observedAt) &&
		!fresh(input.communicationEvidence.observedAt)
	)
		result = {
			...result,
			communication: 'unknown',
			...(input.replicaCount !== undefined && 'allocation' in input && { allocation: null }),
			readyStandbys: undefined,
			standbyAllocationIds: undefined,
			communicationEvidence: { state: 'unknown', reason: 'stale_observation' }
		};
	if (input.standbyReports) {
		const reports = input.standbyReports.filter((r) => fresh(r.observedAt));
		result = {
			...result,
			standbyReports: reports,
			standbyAllocationIds: reports.map((r) => r.allocationId),
			readyStandbys: reports.length
		};
	}
	return result;
}

/** What the status path is derived from, as both the list and the detail report it. */
export type StatusInput = Pick<
	DeploymentSummary,
	| 'requested'
	| 'allocation'
	| 'communication'
	| 'approval'
	| 'approvalEvidence'
	| 'runtimeState'
	| 'runningReplicas'
>;

const failedClientStates = new Set(['failed', 'lost']);

/**
 * Derives the status path from what the manager reports. A running allocation is not shown as
 * control. Inventory membership is independent of the allocation and communication.
 */
export function statusPath({
	requested,
	runtimeState,
	allocation,
	runningReplicas,
	communication,
	approval: membership
}: StatusInput): StatusPath {
	const approval: HopState =
		membership === 'verified' ? 'verified' : membership === 'not-added' ? 'pending' : 'unknown';
	if (requested === null) {
		return { requested: 'unknown', allocation: 'unknown', control: 'unknown', approval };
	}
	if (runtimeState && runtimeState !== 'present')
		return {
			requested: requested === 'running' ? 'verified' : 'inactive',
			allocation: 'unknown',
			control: 'unknown',
			approval
		};
	if (requested === 'stopped') {
		return { requested: 'inactive', allocation: 'inactive', control: 'inactive', approval };
	}
	const allocationState: HopState =
		allocation?.status === 'running' || (runningReplicas ?? 0) > 0
			? 'verified'
			: allocation && failedClientStates.has(allocation.status)
				? 'failed'
				: 'pending';
	const control: HopState =
		communication === 'driver-reports-connected'
			? 'verified'
			: communication === 'check-failed'
				? 'failed'
				: 'unknown';
	return { requested: 'verified', allocation: allocationState, control, approval };
}

/**
 * The allocation an operator means by "where it runs", chosen as the manager does for the list:
 * the one Nomad wants running for the newest job version.
 */
export function currentAllocation(
	allocations: readonly Allocation[],
	stopping = false
): Allocation | null {
	let current: Allocation | null = null;
	for (const allocation of allocations) {
		if (allocation.desired !== 'run' && !(stopping && allocation.status === 'running')) continue;
		if (!current || (allocation.jobVersion ?? 0) > (current.jobVersion ?? 0)) current = allocation;
	}
	return current;
}

/** The detail view reports every allocation; the status path needs the current one. */
export function detailStatusInput(deployment: Deployment): StatusInput {
	return {
		requested: deployment.requested,
		runtimeState: deployment.runtimeState,
		runningReplicas: deployment.runningReplicas,
		communication: deployment.communication,
		approval: deployment.approval,
		approvalEvidence: deployment.approvalEvidence,
		allocation:
			deployment.replicaCount === undefined
				? currentAllocation(deployment.allocations, deployment.requested === 'stopped')
				: (deployment.allocations.find(
						(a) =>
							deployment.communication === 'driver-reports-connected' &&
							a.id === deployment.communicationEvidence.allocationId
					) ?? null)
	};
}
