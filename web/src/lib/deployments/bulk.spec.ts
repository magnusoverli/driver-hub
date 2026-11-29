import { describe, expect, it } from 'vitest';
import { bulkEligible, bulkTargets } from './bulk';
import type { DeploymentSummary } from './queries';

const base: DeploymentSummary = {
	nodeId: '11111111-1111-4111-8111-111111111111',
	driverId: 'meter',
	version: '1.2.0',
	label: 'Studio 3 meter',
	status: 'running',
	revision: 7,
	requiresOriginalStopped: false,
	requested: 'running',
	communication: 'unknown',
	communicationEvidence: { state: 'unknown', reason: 'no_control_check' },
	approval: 'unknown',
	approvalEvidence: { reason: 'reader_not_configured' },
	allocation: null
};
const device = (id: number, change: Partial<DeploymentSummary>): DeploymentSummary => ({
	...base,
	nodeId: `${id}1111111-1111-4111-8111-111111111111`,
	...change
});

const runningDevice = device(1, {});
const stoppedDevice = device(2, { requested: 'stopped', revision: 3 });
const migration = device(3, { requested: 'stopped', requiresOriginalStopped: true });
const unreported = device(4, { requested: null });
const rows = [runningDevice, stoppedDevice, migration, unreported];
const updates = new Map([
	[runningDevice.nodeId, { version: '1.3.0', retained: true }],
	[stoppedDevice.nodeId, { version: '1.4.0', retained: false }]
]);

describe('bulk actions', () => {
	it('plans each device at the revision the list showed', () => {
		const [target] = bulkTargets('stop', [runningDevice], updates);
		expect(target.input).toEqual({ nodeId: runningDevice.nodeId, revision: 7, version: undefined });
		expect(target.skip).toBeUndefined();
	});

	it('leaves devices alone that the action does not apply to, saying why', () => {
		const start = bulkTargets('start', rows, updates);
		expect(start.map((target) => target.skip === undefined)).toEqual([false, true, false, false]);
		expect(bulkEligible('stop', rows, updates)).toBe(1);
		expect(bulkEligible('restart', rows, updates)).toBe(1);
	});

	it('updates only to a downloaded newer version and keeps the configuration', () => {
		const update = bulkTargets('update', rows, updates);
		expect(update[0].version).toBe('1.3.0');
		expect(update[0].input).toEqual({
			nodeId: runningDevice.nodeId,
			revision: 7,
			version: '1.3.0'
		});
		expect(update[1].skip).toBeDefined();
		expect(bulkEligible('update', rows, updates)).toBe(1);
	});
});
