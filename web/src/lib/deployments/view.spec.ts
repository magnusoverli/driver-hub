import { describe, expect, it } from 'vitest';
import type { RetainedRelease } from '#lib/catalog/queries.js';
import type { DeploymentSummary } from './queries';
import {
	compareVersions,
	condition,
	checkState,
	evidenceText,
	inventoryState,
	integrationStage,
	videoIPathConnectivity,
	deviceContact,
	deviceIssues,
	runState,
	filterQuery,
	hopExplanations,
	imageDigest,
	labelProblem,
	matchesFilter,
	matchesSearch,
	shortDigest,
	sortByName,
	updateHints,
	updateTargets
} from './view';

const running: DeploymentSummary = {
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
	allocation: { id: 'a', host: 'client-2', desired: 'run', status: 'running' }
};

const retained = (driverId: string, version: string, origin = 'maintainer'): RetainedRelease => ({
	driverId,
	version,
	origin,
	displayName: driverId,
	digest: `sha256:${'0'.repeat(64)}`
});

describe('condition', () => {
	it('summarises the status path in one word, never claiming control without evidence', () => {
		expect(condition(running)).toBe('running');
		expect(condition({ ...running, communication: 'driver-reports-connected' })).toBe('connected');
		expect(condition({ ...running, communication: 'check-failed' })).toBe('check-failed');
		expect(condition({ ...running, allocation: null })).toBe('starting');
		expect(condition({ ...running, allocation: { ...running.allocation!, status: 'lost' } })).toBe(
			'allocation-failed'
		);
		expect(condition({ ...running, requested: 'stopped', allocation: null })).toBe('stopped');
		expect(condition({ ...running, requested: null })).toBe('unavailable');
	});
});

describe('run, check and inventory states', () => {
	it('separates whether Nomad runs the driver from what its control check reports', () => {
		expect(runState(running)).toBe('running');
		expect(runState({ ...running, allocation: null })).toBe('starting');
		expect(runState({ ...running, allocation: { ...running.allocation!, status: 'failed' } })).toBe(
			'failed'
		);
		expect(runState({ ...running, requested: 'stopped' })).toBe('running');
		expect(runState({ ...running, requested: 'stopped', allocation: null })).toBe('stopped');
		expect(runState({ ...running, requested: null })).toBe('unknown');
		// A failing check does not change the run state.
		expect(runState({ ...running, communication: 'check-failed' })).toBe('running');
	});

	it('reports the control check, telling a missing check from a missing result', () => {
		expect(checkState(running)).toBe('none');
		const evidence = { state: 'unknown', reason: 'no_observation' };
		expect(checkState({ ...running, communicationEvidence: evidence })).toBe('unknown');
		expect(checkState({ ...running, communication: 'driver-reports-connected' })).toBe('passing');
		expect(checkState({ ...running, communication: 'check-failed' })).toBe('failing');
		expect(checkState({ ...running, requested: 'stopped' })).toBe('inactive');
	});

	it('reads Inventory membership without implying a connection', () => {
		expect(inventoryState(running)).toBe('unknown');
		expect(inventoryState({ ...running, approval: 'verified' })).toBe('listed');
		expect(inventoryState({ ...running, approval: 'not-added' })).toBe('missing');
	});

	it('keeps physical contact, topology placement and VideoIPath health independent', () => {
		const row: DeploymentSummary = {
			...running,
			deviceConnection: { state: 'connected' },
			approval: 'verified',
			approvalEvidence: {
				reason: 'inventory_match',
				device: {
					id: 'device3',
					inTopology: true,
					syncSeverity: 3,
					reachable: false,
					stateName: 'Enabled'
				}
			}
		};
		expect(integrationStage(row)).toBe('In topology');
		expect(videoIPathConnectivity(row).label).toBe('Unreachable');
		expect(deviceContact(row).label).toBe('Connected');
		expect(deviceIssues(row).map((issue) => issue.reason)).toEqual([
			'VideoIPath cannot reach the device',
			'VideoIPath topology is out of sync'
		]);
		row.approvalEvidence.device = { id: 'device3', syncSeverity: 2, stateName: 'normal' };
		expect(integrationStage(row)).toBe('Integrated');
		expect(deviceIssues(row)).toEqual([]);
		expect(videoIPathConnectivity(row).label).toBe('Unknown');
		row.approvalEvidence.device = { id: 'device3', syncSeverity: 1, reachable: true };
		expect(integrationStage(row)).toBe('Integrated');
		expect(videoIPathConnectivity(row).label).toBe('OK');
		row.approvalEvidence.device.inTopology = false;
		expect(integrationStage(row)).toBe('Integrated');
		row.approvalEvidence.device.inTopology = true;
		expect(integrationStage(row)).toBe('In topology');
		row.approval = 'unknown';
		expect(integrationStage(row)).toBe('Unknown');
		expect(videoIPathConnectivity(row).label).toBe('Unknown');
		row.approval = 'not-added';
		expect(integrationStage(row)).toBe('No matching node ID');
		expect(videoIPathConnectivity(row)).toEqual({ label: 'Unknown', tone: 'neutral' });
		expect(matchesFilter(row, 'attention')).toBe(false);
		expect(matchesFilter({ ...row, communication: 'check-failed' }, 'attention')).toBe(true);
	});
});

describe('attention reasons', () => {
	const observedAt = '2026-11-30T18:25:46Z';
	it.each([
		[
			{ allocation: { ...running.allocation!, status: 'lost' } },
			'Allocation failed',
			'allocations'
		],
		[
			{
				allocation: null,
				placementFailures: [
					{
						group: 'driver',
						nodesEvaluated: 2,
						nodesFiltered: 1,
						nodesExhausted: 1,
						resources: { memory: 1 },
						constraints: {}
					}
				]
			},
			'Nomad cannot place the driver',
			'evaluations'
		],
		[
			{ deviceConnection: { state: 'disconnected', detail: 'TCP connection closed' } },
			'device is disconnected: TCP connection closed',
			'status'
		],
		[{ communication: 'check-failed' }, 'Combined driver check failed', 'status'],
		[{ runtimeState: 'unknown' }, 'Nomad could not report', 'status'],
		[{ runtimeState: 'other_target' }, 'Different Nomad target', 'status'],
		[{ runtimeState: 'conflict' }, 'Job changed outside Hub', 'status'],
		[{ runtimeState: 'missing' }, 'Job missing', 'status'],
		[{ pendingDeletion: true }, 'Deletion needs cleanup', 'events']
	] satisfies [Partial<DeploymentSummary>, string, string][])(
		'explains %j',
		(fields, reason, evidence) => {
			const row = { ...running, ...fields };
			expect(matchesFilter(row, 'attention')).toBe(true);
			const issues = deviceIssues(row);
			expect(issues).toHaveLength(1);
			expect(issues[0].reason).toContain(reason);
			expect(issues[0].evidence).toBe(evidence);
		}
	);

	it('preserves independent observations and their timestamps as each recovers', () => {
		const row: DeploymentSummary = {
			...running,
			approval: 'verified',
			approvalEvidence: {
				reason: 'inventory_match',
				observedAt,
				device: { id: 'device3', syncSeverity: 0, stateName: 'No_Contact' }
			}
		};
		expect(deviceIssues(row)).toMatchObject([
			{
				reason: 'VideoIPath reports device state: No_Contact',
				source: 'VideoIPath',
				at: observedAt
			},
			{
				reason: 'VideoIPath reports no driver for this topology device',
				evidence: 'videoipath',
				at: observedAt
			}
		]);
		row.approvalEvidence.device!.stateName = 'normal';
		expect(deviceIssues(row)).toHaveLength(1);
		row.approvalEvidence.device!.syncSeverity = 1;
		expect(matchesFilter(row, 'attention')).toBe(false);
	});

	it('shows the failure behind a retrying start, but drops it once the allocation runs', () => {
		const allocation = {
			...running.allocation!,
			status: 'pending',
			restarts: 1,
			events: [
				{ type: 'Driver Failure', failsTask: true, message: 'Container exited', time: observedAt }
			]
		};
		expect(deviceIssues({ ...running, allocation })).toMatchObject([
			{
				reason: 'Driver Failure: Container exited',
				source: 'Nomad',
				at: observedAt,
				evidence: 'allocations'
			}
		]);
		expect(deviceIssues({ ...running, allocation: { ...allocation, status: 'running' } })).toEqual(
			[]
		);
	});

	it('does not flag an ordinary start, intentional stop, unsupported check or missing inventory entry', () => {
		for (const row of [
			running,
			{ ...running, allocation: null },
			{ ...running, requested: 'stopped' as const, allocation: null },
			{ ...running, approval: 'not-added' as const }
		])
			expect(deviceIssues(row)).toEqual([]);
	});
});

describe('list filters', () => {
	it('keeps named devices first, alphabetically and numerically, then unnamed ones by ID', () => {
		const rows = [
			{ ...running, label: null, nodeId: 'b' },
			{ ...running, label: 'Studio 10', nodeId: 'c' },
			{ ...running, label: null, nodeId: 'a' },
			{ ...running, label: 'studio 2', nodeId: 'd' }
		];
		expect(sortByName(rows).map((row) => row.nodeId)).toEqual(['d', 'c', 'a', 'b']);
	});

	it('matches name, node ID, driver, version and client without regard to case', () => {
		expect(matchesSearch(running, 'STUDIO')).toBe(true);
		expect(matchesSearch(running, '1111-4111')).toBe(true);
		expect(matchesSearch(running, 'meter 1.2')).toBe(false);
		expect(matchesSearch(running, '1.2.0')).toBe(true);
		expect(matchesSearch(running, 'client-2')).toBe(true);
		expect(matchesSearch(running, '   ')).toBe(true);
		expect(matchesSearch({ ...running, label: null, allocation: null }, 'studio')).toBe(false);
	});

	it('groups by observed run state, and by attention across states', () => {
		expect(matchesFilter({ ...running, allocation: null }, 'running')).toBe(false);
		expect(matchesFilter({ ...running, allocation: null }, 'starting')).toBe(true);
		const unavailable = { ...running, requested: null };
		expect(matchesFilter(running, 'running')).toBe(true);
		expect(matchesFilter(running, 'stopped')).toBe(false);
		expect(matchesFilter(unavailable, 'running')).toBe(false);
		expect(matchesFilter(unavailable, 'attention')).toBe(true);
		expect(matchesFilter(unavailable, 'all')).toBe(true);
		expect(matchesFilter(running, 'updates')).toBe(false);
		expect(
			matchesFilter(
				running,
				'updates',
				new Map([[running.nodeId, { version: '2.0.0', retained: true }]])
			)
		).toBe(true);
	});

	it('round-trips the view through the address query', () => {
		expect(filterQuery('', 'all')).toBe('');
		expect(filterQuery('  rack b ', 'attention')).toBe('?q=rack%20b&show=attention');
		expect(filterQuery('', 'stopped')).toBe('?show=stopped');
	});
});

describe('versions', () => {
	it('orders by SemVer precedence, including prereleases and large numbers', () => {
		const ordered = [
			'1.0.0-alpha',
			'1.0.0-alpha.1',
			'1.0.0-alpha.beta',
			'1.0.0-beta.2',
			'1.0.0-beta.11',
			'1.0.0-rc.1',
			'1.0.0',
			'1.2.0',
			'1.10.0',
			'99999999999999999999.0.0'
		];
		const shuffled = [...ordered].reverse();
		expect(shuffled.sort(compareVersions)).toEqual(ordered);
		expect(compareVersions('1.0.0+build.1', '1.0.0+build.2')).toBe(0);
	});

	it('offers every other retained version of the same driver, newest first', () => {
		const targets = updateTargets(running, [
			retained('meter', '1.1.0'),
			retained('meter', '1.2.0'),
			retained('meter', '1.10.0'),
			retained('gateway', '9.0.0'),
			retained('meter', '0.0.0-local.20261126', 'customer')
		]);
		expect(targets.map((t) => [t.version, t.newer])).toEqual([
			['1.10.0', true],
			['1.1.0', false],
			['0.0.0-local.20261126', false]
		]);
	});

	it('does not infer a software version from a local build ID', () => {
		const build = { ...running, version: '0.0.0-local.1' };
		expect(updateTargets(build, [retained('meter', '2.0.0')])[0].newer).toBe(false);
	});

	it('compares published suggestions to the build software version and deploys the exact build', () => {
		const build = {
			...retained('meter', '0.0.0-local.904ede14', 'customer'),
			softwareVersion: '0.7.0'
		};
		const device = { ...running, version: '0.6.1' };
		const upstream = { ...device, availableVersion: '0.6.2' };
		expect(updateHints([device], [upstream], [build]).get(device.nodeId)).toMatchObject({
			version: build.version,
			retained: true
		});
		expect(
			updateHints([device], [{ ...upstream, availableVersion: '0.8.0' }], [build]).get(
				device.nodeId
			)
		).toEqual({
			version: '0.8.0',
			retained: false
		});
		expect(
			updateTargets({ ...device, version: build.version }, [build, retained('meter', '0.8.0')])[0]
				.newer
		).toBe(true);
	});

	it('recommends a newer local software version by exact build identity', () => {
		const local = (id: string, softwareVersion?: string) => ({
			...retained('meter', `0.0.0-local.${id}`, 'customer'),
			softwareVersion
		});
		const current = local('b30158b3', '0.0.3-dev');
		const next = local('5a02ad22', '0.0.4-dev');
		const older = local('ffffffff', '0.0.2-dev');
		const same = local('deadcafe', '0.0.3-dev');
		const releases = [local('686a5ae3'), current, older, same, local('aaaaaaaa', 'nightly'), next];
		const device = { ...running, version: current.version };
		const targets = updateTargets(device, releases);
		expect(targets[0]).toMatchObject({
			version: next.version,
			label: '0.0.4-dev (build 5a02ad22)',
			newer: true
		});
		expect(targets.filter((t) => t.older).map((t) => t.version)).toEqual([older.version]);
		expect(targets.filter((t) => t.newer).map((t) => t.version)).toEqual([next.version]);
		expect(updateHints([device], [], releases).get(device.nodeId)).toEqual({
			version: next.version,
			label: targets[0].label,
			retained: true
		});
		expect(
			updateTargets({ ...device, version: releases[0].version }, releases).every(
				(t) => !t.newer && !t.older
			)
		).toBe(true);
	});

	it('hints at a retained update, or a newer upstream one that still has to be downloaded', () => {
		const other = { ...running, nodeId: 'other', version: '1.10.0' };
		const suggestions = [
			{ nodeId: running.nodeId, driverId: 'meter', version: '1.2.0', availableVersion: '1.3.0' },
			{ nodeId: other.nodeId, driverId: 'meter', version: '1.10.0', availableVersion: '1.11.0' }
		];
		const hints = updateHints([running, other], suggestions, [
			retained('meter', '1.3.0'),
			retained('meter', '1.10.0')
		]);
		// A newer retained version outranks an older upstream suggestion.
		expect(hints.get(running.nodeId)).toEqual({ version: '1.10.0', retained: true });
		expect(hints.get(other.nodeId)).toEqual({ version: '1.11.0', retained: false });
		// An upstream suggestion that is already retained is ready to deploy.
		expect(
			updateHints([running], suggestions, [retained('meter', '1.3.0')]).get(running.nodeId)
		).toEqual({ version: '1.3.0', retained: true });
		expect(updateHints([other], [], [retained('meter', '1.3.0')]).size).toBe(0);
	});
});

describe('evidence and hops', () => {
	it('explains why there is no evidence of control', () => {
		expect(evidenceText({ state: 'unknown', reason: 'stale_observation' })).toMatch(/30 seconds/);
		expect(evidenceText({ state: 'unknown', reason: 'something_new' })).toMatch(/something_new/);
		expect(
			evidenceText({
				state: 'driver-reports-connected',
				reason: 'fresh_observation',
				observedAt: '2026-11-26T10:00:00Z'
			})
		).toMatch(/connected at/);
	});

	it('describes where the allocation stands', () => {
		const hop = (input: Partial<DeploymentSummary>) =>
			hopExplanations({ ...running, ...input }).allocation;
		expect(hop({})).toBe('Running on client-2.');
		expect(hop({ allocation: { ...running.allocation!, restarts: 3 } })).toMatch(/restarts: 3/);
		expect(hop({ allocation: null })).toMatch(/not placed/);
		expect(hop({ allocation: { id: 'a', desired: 'run', status: 'pending' } })).toMatch(
			/an unknown client, but not running yet \(pending\)/
		);
		expect(hop({ requested: 'stopped' })).toMatch(/stopped/);
		expect(hopExplanations(running).approval).toContain('Environment → VideoIPath');
	});
});

describe('labels and identifiers', () => {
	it('mirrors the manager rule for device names', () => {
		expect(labelProblem('  Studio 3 meter ')).toBeNull();
		expect(labelProblem('   ')).not.toBeNull();
		expect(labelProblem('x'.repeat(80))).toBeNull();
		expect(labelProblem('x'.repeat(81))).not.toBeNull();
		// Characters, not UTF-16 code units, as the manager counts them.
		expect(labelProblem('📟'.repeat(80))).toBeNull();
		expect(labelProblem('line\nbreak')).not.toBeNull();
	});

	it('shows the digest of a pinned image briefly', () => {
		const digest = `sha256:${'ab'.repeat(32)}`;
		expect(imageDigest(`images.site/driverhub/key@${digest}`)).toBe(digest);
		expect(shortDigest(digest)).toBe('sha256:abababababab');
		expect(shortDigest('not-a-digest')).toBe('not-a-digest');
	});
});
