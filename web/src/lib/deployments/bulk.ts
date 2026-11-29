import { m } from '#lib/paraglide/messages.js';
import type { ActionInput } from './lifecycle';
import type { DeploymentSummary } from './queries';
import type { UpdateHint } from './view';

/** Lifecycle changes that can be applied to several devices at once. */
export type BulkAction = 'start' | 'stop' | 'restart' | 'update';
export const BULK_ACTIONS: readonly BulkAction[] = ['start', 'stop', 'restart', 'update'];

export interface BulkTarget {
	row: DeploymentSummary;
	input: ActionInput;
	/** Update only: the downloaded version the device moves to. */
	version?: string;
	/** Why this device is left alone, if it is. */
	skip?: string;
}

/** Why a device cannot take part in a bulk action, or undefined when it can. */
export function bulkSkipReason(
	action: BulkAction,
	row: DeploymentSummary,
	updates: ReadonlyMap<string, UpdateHint>
): string | undefined {
	if (
		row.requested === null ||
		row.pendingDeletion ||
		(row.runtimeState && row.runtimeState !== 'present')
	)
		return m.bulk_skip_unavailable();
	switch (action) {
		case 'start':
			if (row.requested === 'running') return m.bulk_skip_running();
			// Starting a migration needs the operator to confirm the original driver is stopped.
			if (row.requiresOriginalStopped) return m.bulk_skip_migration();
			return undefined;
		case 'stop':
		case 'restart':
			return row.requested === 'stopped' ? m.bulk_skip_stopped() : undefined;
		case 'update':
			return updates.get(row.nodeId)?.retained ? undefined : m.bulk_skip_no_update();
	}
}

/**
 * One planned change per selected device, at the revision the list showed. Updates move to the
 * newest downloaded version and keep the device's configuration.
 */
export function bulkTargets(
	action: BulkAction,
	rows: readonly DeploymentSummary[],
	updates: ReadonlyMap<string, UpdateHint>
): BulkTarget[] {
	return rows.map((row) => {
		const skip = bulkSkipReason(action, row, updates);
		const version = action === 'update' && !skip ? updates.get(row.nodeId)?.version : undefined;
		return {
			row,
			version,
			skip,
			input: {
				nodeId: row.nodeId,
				revision: row.revision,
				deviceRevision: row.deviceRevision,
				version
			}
		};
	});
}

/** How many of the selected devices an action applies to, for menu labels. */
export function bulkEligible(
	action: BulkAction,
	rows: readonly DeploymentSummary[],
	updates: ReadonlyMap<string, UpdateHint>
): number {
	return rows.filter((row) => !bulkSkipReason(action, row, updates)).length;
}
