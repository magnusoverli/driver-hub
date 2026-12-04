import { accessibilityViolations } from '../accessibility';
import { expect, test, type Page } from '@playwright/test';
import type { ResponseBody } from '#lib/api/types.js';
import { ADMIN, FAKE_NOMAD_URL } from '../environment.mjs';
import { createAccount, signIn } from '../support';
import { changeElsewhere, DEVICES, resetCluster, setScenario, stubUpdates } from './fixture';

const { studio, gateway, control, truck, migrated } = DEVICES;
const detail = (nodeId: string) => `/devices/${nodeId}`;

test.beforeEach(async ({ page }) => {
	await resetCluster();
	await stubUpdates(page);
});

function statusOf(page: Page) {
	return page.getByRole('list', { name: 'Status' });
}

function cellOf(page: Page, condition: 'desired' | 'allocation' | 'control' | 'inventory') {
	return statusOf(page).locator(`[data-condition="${condition}"]`);
}

test('device overview identifies the active host and both passive standbys from fresh checks', async ({
	page
}) => {
	let stale = false;
	let promoted = false;
	await page.route(`**/api/v1/deployments/${studio.nodeId}`, async (route) => {
		const response = await route.fetch();
		const body = (await response.json()) as ResponseBody<'/deployments/{nodeId}', 'get'>;
		const allocations = ['nomad-1', 'nomad-2', 'nomad-3'].map((host) => ({
			...body.allocations[0],
			id: crypto.randomUUID(),
			host,
			desired: 'run',
			status: 'running'
		}));
		const observedAt = new Date(Date.now() - (stale ? 60000 : 0)).toISOString();
		const retiring = promoted ? [{ ...allocations[1], desired: 'stop' }] : [];
		const passive = promoted ? [allocations[0]] : [allocations[0], allocations[2]];
		await route.fulfill({
			json: {
				...body,
				allocations: promoted ? [allocations[0], retiring[0], allocations[2]] : allocations,
				retiringAllocations: retiring,
				runningReplicas: promoted ? 2 : 3,
				replicaCount: 3,
				readyStandbys: passive.length,
				standbyAllocationIds: passive.map((a) => a.id),
				standbyReports: passive.map((a) => ({ allocationId: a.id, observedAt })),
				communication: 'driver-reports-connected',
				communicationEvidence: {
					state: 'driver-reports-connected',
					reason: 'fresh_observation',
					observedAt,
					allocationId: allocations[promoted ? 2 : 1].id
				},
				asOf: new Date().toISOString()
			}
		});
	});
	await signIn(page, ADMIN, detail(studio.nodeId));
	const placement = page.getByRole('region', { name: 'Driver nodes' });
	await expect(placement).toContainText(/Active node\s*nomad-2/);
	await expect(placement).toContainText(/Passive standby nodes\s*nomad-1\s*nomad-3/);
	await expect(placement).toContainText('2 of 2 ready');
	await page.getByRole('tab', { name: /Allocations/ }).click();
	await expect(page.getByRole('row').filter({ hasText: 'nomad-1' })).toContainText(
		'Passive standby'
	);
	await expect(page.getByRole('row').filter({ hasText: 'nomad-2' })).toContainText('Active');
	await page.goto(detail(studio.nodeId));
	await expect(placement).toContainText('2 of 2 ready');
	promoted = true;
	await expect(placement).toContainText(/Active node\s*nomad-3/, { timeout: 9000 });
	await expect(placement).toContainText('1 of 2 ready');
	await expect(placement).toContainText('nomad-2: retiring · exit unconfirmed');
	promoted = false;
	stale = true;
	await page.goto(detail(studio.nodeId));
	await expect(placement).toContainText('No active node confirmed');
	await expect(placement).toContainText('No standby confirmed');
	await expect(placement).toContainText('Role unconfirmed: nomad-1, nomad-2, nomad-3');
});

async function openAction(page: Page, button: string) {
	await page.getByRole('button', { name: button, exact: true }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText('Asking Nomad for a plan…')).toBeHidden();
	return dialog;
}

test('the list shows each device with what Hub can verify, and keeps the view in the address', async ({
	page
}) => {
	await stubUpdates(page, [
		{
			nodeId: control.nodeId,
			driverId: 'exampleco-meter',
			version: '1.4.0',
			availableVersion: '1.5.0'
		}
	]);
	await signIn(page, ADMIN, '/deployments');
	const rows = page.getByRole('table', { name: 'Devices' }).getByRole('row');
	await expect(rows).toHaveCount(7);

	const row = (name: string | RegExp) => page.getByRole('row', { name });
	const cell = (name: RegExp, column: string) => row(name).locator(`[data-column="${column}"]`);
	await expect(cell(/Studio 3 meter/, 'state')).toHaveText('Running');
	await expect(row(/Studio 3 meter/)).toContainText('Namespace: default');
	await expect(cell(/Studio 3 meter/, 'control')).toHaveText('Passing');
	await expect(cell(/Studio 3 meter/, 'device-connection')).toHaveText(
		'Not supported by this driver'
	);
	await expect(
		page.getByRole('columnheader', { name: /^VideoIPath (status|connectivity)$/ })
	).toHaveCount(0);
	await expect(row(/Studio 3 meter/)).toContainText('Update 1.4.0 ready');
	await expect(row(/Studio 3 meter/)).toContainText(/nomad-client-\d/);
	await expect(cell(/Control room meter/, 'state')).toHaveText('Running');
	await expect(cell(/Control room meter/, 'device-connection')).toHaveText('Connected');
	await expect(cell(/Control room meter/, 'control')).toHaveText('Failing');
	await expect(row(/Control room meter/)).toContainText('1.5.0 published');
	await expect(cell(/Rack B gateway/, 'state')).toHaveText('Starting');
	await expect(cell(/Rack B gateway/, 'control')).toHaveText('No check');
	await expect(cell(/Truck 2 meter/, 'state')).toHaveText('Runtime unavailable');
	await expect(row(/Edit suite meter/)).toContainText('Replaces external driver');
	await expect(cell(/Unnamed device/, 'state')).toHaveText('Stopped');

	await page.getByRole('radio', { name: /Needs attention/ }).click();
	await expect(rows).toHaveCount(4);
	await expect(page).toHaveURL('/devices?show=attention');
	await page.getByLabel('Filter devices').fill('truck');
	await expect(rows).toHaveCount(2);
	await expect(page.getByText('Showing 1 of 6')).toBeVisible();

	await page.reload();
	await expect(page.getByLabel('Filter devices')).toHaveValue('truck');
	await expect(page.getByRole('radio', { name: /Needs attention/ })).toBeChecked();
	await page.getByLabel('Filter devices').fill('no such device');
	await page.getByRole('button', { name: 'Show all devices' }).click();
	await expect(rows).toHaveCount(7);
	await expect(page).toHaveURL('/devices');
});

test('VideoIPath placement stays separate from connectivity and the combined check', async ({
	page
}) => {
	await page.setViewportSize({ width: 1920, height: 900 });
	await page.route('**/api/v1/deployments', async (route) => {
		const response = await route.fetch();
		const body = (await response.json()) as ResponseBody<'/deployments', 'get'>;
		const meter = body.deployments.find((row) => row.nodeId === studio.nodeId);
		if (!meter) throw new Error('Expected the seeded Studio 3 meter');
		meter.version = '0.0.0-local.b30158b3-a549-4700-b109-c331758ab984';
		meter.approval = 'verified';
		meter.approvalEvidence = {
			reason: 'inventory_match',
			observedAt: body.asOf,
			device: {
				id: 'device3',
				inTopology: true,
				syncSeverity: 3,
				reachable: false,
				stateName: 'normal'
			}
		};
		await route.fulfill({ response, json: body });
	});
	await signIn(page, ADMIN, '/devices');
	await expect(
		page.getByRole('columnheader', { name: 'VideoIPath status', exact: true })
	).toBeVisible();
	await expect(
		page.getByRole('columnheader', { name: 'VideoIPath Inspect reachability', exact: true })
	).toBeVisible();
	const meter = page.getByRole('row', { name: /Studio 3 meter/ });
	await expect(meter.locator('[data-column="inventory"]')).toHaveText('In topology');
	await expect(meter.locator('[data-column="vip-connectivity"]')).toHaveText('Unreachable');
	await expect(meter.locator('[data-column="control"]')).toHaveText('Passing');
	const stopped = page.getByRole('row', { name: /Unnamed device/ });
	for (const column of ['inventory', 'vip-connectivity', 'control']) {
		await expect(stopped.locator(`[data-column="${column}"]`)).toHaveText('—');
	}
	const table = page.getByRole('table', { name: 'Devices' });
	expect(
		await table.evaluate((element) => {
			const container = element.parentElement!;
			return (
				container.scrollWidth <= container.clientWidth + 1 &&
				window.innerWidth - container.getBoundingClientRect().right < 48
			);
		})
	).toBe(true);
});

test('stop confirmation fits the full version and result without a horizontal scroll', async ({
	page
}) => {
	const version = '0.0.0-local.5a02ad22-355d-47fb-bcee-45731be2e9f5';
	await page.route('**/api/v1/deployments', async (route) => {
		const response = await route.fetch();
		const body = (await response.json()) as ResponseBody<'/deployments', 'get'>;
		const meter = body.deployments.find((row) => row.nodeId === studio.nodeId)!;
		meter.version = version;
		await route.fulfill({ response, json: body });
	});
	await signIn(page, ADMIN, '/devices');
	await page.getByRole('button', { name: 'Actions for Studio 3 meter' }).click();
	await page.getByRole('menuitem', { name: 'Stop', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText(version)).toBeVisible();
	for (const width of [1230, 390]) {
		await page.setViewportSize({ width, height: 663 });
		await expect(dialog.getByRole('button', { name: 'Stop (1)' })).toBeInViewport();
		expect(
			await dialog.evaluate((el) =>
				[el, ...el.querySelectorAll('.dialog-body,.table-scroll')].every(
					(part) =>
						part.scrollWidth <= part.clientWidth + 1 && part.scrollHeight <= part.clientHeight + 1
				)
			)
		).toBe(true);
	}
});

test('one affected device carries its reasons from the dashboard through the list to the evidence', async ({
	page
}) => {
	let reachable = false;
	let syncSeverity = 3;
	const evidence = (observedAt: string) => ({
		approval: 'verified',
		approvalEvidence: {
			reason: 'inventory_match',
			observedAt,
			device: { id: 'device3', inTopology: true, syncSeverity, reachable, stateName: 'normal' }
		}
	});
	await page.route('**/api/v1/deployments', async (route) => {
		const response = await route.fetch();
		const body = (await response.json()) as ResponseBody<'/deployments', 'get'>;
		Object.assign(
			body.deployments.find((row) => row.nodeId === studio.nodeId)!,
			evidence(body.asOf)
		);
		await route.fulfill({ response, json: body });
	});
	await page.route(`**/api/v1/deployments/${studio.nodeId}`, async (route) => {
		const response = await route.fetch();
		const body = (await response.json()) as ResponseBody<'/deployments/{nodeId}', 'get'>;
		await route.fulfill({ response, json: { ...body, ...evidence(body.asOf) } });
	});
	await signIn(page, ADMIN, '/');
	const card = page.getByRole('region', { name: 'Needs attention' });
	const item = card.getByRole('listitem').filter({ hasText: 'Studio 3 meter' });
	await expect(item).toContainText('VideoIPath cannot reach the device · +1 more');
	const tile = page.locator('a.tile[href="/devices?show=attention"]');
	// The count is of devices, even though Studio 3 has two independent issues.
	const affected = parseInt(await tile.innerText(), 10);
	await tile.click();
	await expect(page.locator('tr[data-node-id]')).toHaveCount(affected);
	const row = page.getByRole('row', { name: /Studio 3 meter/ });
	await expect(row).toContainText('VideoIPath cannot reach the device');
	await row.getByRole('link', { name: 'Studio 3 meter' }).click();
	const issues = page.getByRole('list', { name: 'Needs attention' });
	await expect(issues.getByRole('listitem')).toHaveCount(2);
	const sync = issues
		.getByRole('listitem')
		.filter({ hasText: 'VideoIPath topology is out of sync' });
	await expect(sync.locator('time')).toHaveAttribute('datetime', /T/);
	await page.getByRole('tab', { name: /Allocations/ }).click();
	await sync.getByRole('button', { name: 'VideoIPath device status' }).click();
	await expect(page.locator('#device-videoipath')).toBeFocused();
	reachable = true;
	await page.reload();
	await expect(issues.getByRole('listitem')).toHaveCount(1);
	await expect(sync).toBeVisible();
	await page.goto('/devices');
	await expect(row).toContainText('VideoIPath topology is out of sync');
	await expect(row.locator('[data-column="state"]')).toHaveText('Running');
	await expect(row.locator('[data-column="vip-connectivity"]')).toHaveText('OK');
	syncSeverity = 1;
	await page.goto('/devices?show=attention');
	await page.reload();
	await expect(page.locator('tr[data-node-id]')).toHaveCount(affected - 1);
	await expect(row).toHaveCount(0);
});

test('Dashboard state counts open the same devices and attention links to the reported cause', async ({
	page
}) => {
	await setScenario(studio.nodeId, { allocation: 'failed' });
	await signIn(page, ADMIN, '/');
	await expect(page.getByRole('heading', { name: 'Recent changes' })).toHaveCount(0);
	const issues = page.getByRole('region', { name: 'Needs attention' });
	await expect(issues).toContainText('Failed to start container');
	await expect(issues).toContainText('memory');
	await expect(issues.getByRole('link', { name: 'Studio 3 meter' })).toHaveAttribute(
		'href',
		`${detail(studio.nodeId)}?tab=allocations`
	);
	for (const state of ['Running', 'Starting', 'Failed', 'Unknown', 'Stopped']) {
		const tile = page.locator(`a[href="/devices?show=${state.toLowerCase()}"]`);
		await expect(tile).toHaveText(new RegExp(`^\\d+\\s*${state}$`));
		const count = parseInt(await tile.innerText(), 10);
		await tile.click();
		await expect(page.getByRole('radio', { name: new RegExp(state) })).toBeChecked();
		await expect(page.locator('tr[data-node-id]')).toHaveCount(count);
		await page.goto('/');
	}
});

test('a device shows its status at a glance and its Nomad history in tabs', async ({ page }) => {
	await signIn(page, ADMIN, '/devices');
	await page.getByRole('link', { name: 'Rack B gateway' }).click();
	await expect(page).toHaveURL(detail(gateway.nodeId));
	await expect(page.getByRole('heading', { level: 1, name: 'Rack B gateway' })).toBeVisible();

	await expect(page.getByTestId('device-state')).toHaveText('Starting');
	await expect(page.getByRole('list', { name: 'Needs attention' })).toContainText(
		'Nomad cannot place the driver'
	);
	const status = statusOf(page);
	await expect(status).toContainText(/Placed on nomad-client-\d, but not running yet \(pending\)/);
	await expect(cellOf(page, 'control')).toContainText('No check');
	await expect(cellOf(page, 'inventory')).toContainText('Not read');
	await expect(page.getByText(gateway.nodeId, { exact: true }).first()).toBeVisible();
	await expect(page.getByRole('region', { name: 'Configuration' })).toContainText(
		'gw-rack-b.site.example'
	);

	await page.getByRole('tab', { name: /Allocations/ }).click();
	await expect(page).toHaveURL(`${detail(gateway.nodeId)}?tab=allocations`);
	const allocation = page.getByRole('table', { name: 'Allocations' }).getByRole('row').nth(1);
	const allocationId = await allocation.locator('code').getAttribute('title');
	await expect(allocation.getByRole('link', { name: 'Nomad logs' })).toHaveAttribute(
		'href',
		`${FAKE_NOMAD_URL}/ui/allocations/${allocationId}/driver/logs?namespace=default`
	);

	await page
		.getByRole('list', { name: 'Needs attention' })
		.getByRole('button', { name: 'Scheduler evaluations' })
		.click();
	const evaluations = page.getByRole('table', { name: 'Scheduler evaluations' });
	await expect(evaluations.getByRole('row', { name: /blocked/ })).toContainText(
		'3 clients evaluated, 2 filtered out, 1 without capacity'
	);
	await expect(evaluations).toContainText('memory');

	await page.getByRole('tab', { name: /Versions/ }).click();
	const history = page.getByRole('table', { name: 'Version history' });
	await expect(history.getByRole('row')).toHaveCount(3);
	await expect(history.getByRole('row').nth(1)).toContainText('Current');
});

test('a failed driver says what Nomad reported, with its events and logs one click away', async ({
	page
}) => {
	await setScenario(studio.nodeId, { allocation: 'failed' });
	await signIn(page, ADMIN, detail(studio.nodeId));
	await expect(page.getByTestId('device-state')).toHaveText('Failed');
	const failure = page.getByRole('list', { name: 'Needs attention' });
	await expect(failure).toContainText(
		'Driver Failure: Failed to start container: exec: "/usr/local/bin/driver": no such file or directory'
	);
	await expect(page.getByRole('link', { name: 'Nomad logs', exact: true })).toHaveAttribute(
		'href',
		/\/ui\/allocations\/.+\/driver\/logs/
	);
	await expect(cellOf(page, 'allocation')).toContainText('Failed');

	await failure.getByRole('button', { name: 'Show task events' }).click();
	await expect(page).toHaveURL(`${detail(studio.nodeId)}?tab=allocations`);
	const events = page.getByRole('table', { name: 'Allocations' }).locator('.events');
	await expect(events).toBeVisible();
	await expect(events).toContainText('Not Restarting');
	await expect(events).toContainText('Task received by client');
});

test('an administrator stops, starts and restarts a driver after a one-line confirmation', async ({
	page
}) => {
	await signIn(page, ADMIN, detail(studio.nodeId));

	let dialog = await openAction(page, 'Stop');
	await expect(dialog).toContainText('Control and monitoring through this driver stop');
	await dialog.getByRole('button', { name: 'Stop', exact: true }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText(/^Stop submitted \(revision \d+\)$/)).toBeVisible();
	await expect(page.getByTestId('device-state')).toHaveText('Stopped');
	await expect(statusOf(page)).toContainText(
		'No allocation is wanted while the device is stopped.'
	);

	dialog = await openAction(page, 'Start');
	await dialog.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page.getByText(/^Start submitted \(revision \d+\)$/)).toBeVisible();
	await expect(statusOf(page)).toContainText(/Running on nomad-client-\d\./);
	await expect(statusOf(page)).toContainText('reported VideoIPath and the device connected');

	dialog = await openAction(page, 'Restart');
	await expect(dialog).toContainText('same version and configuration');
	await dialog.getByRole('button', { name: 'Restart', exact: true }).click();
	await expect(page.getByText(/^Restart submitted \(revision \d+\)$/)).toBeVisible();

	// Every change is in the device's event log, newest first, with who made it.
	await page.getByRole('tab', { name: /Events/ }).click();
	const events = page.getByRole('table', { name: 'Device changes' }).getByRole('row');
	await expect(events.nth(1)).toContainText('Restart');
	await expect(events.nth(1)).toContainText(ADMIN.username);
	// Hub checked the result in Nomad: the restarted allocation runs.
	await expect(events.nth(1).locator('[data-column="result"]')).toContainText(
		/Applied\s*on nomad-client-\d/
	);
	await expect(events.nth(2)).toContainText('Start');
	await expect(events.nth(3)).toContainText('Stop');
});

test('selected devices are restarted together, one at a time', async ({ page }) => {
	await signIn(page, ADMIN, '/devices');
	const table = page.getByRole('table', { name: 'Devices' });
	await table.getByLabel('Select Studio 3 meter').check();
	await table.getByLabel('Select Unnamed device').check();
	const bar = page.getByRole('toolbar', { name: 'Actions for the selected devices' });
	await expect(bar).toContainText('2 selected');
	await bar.getByRole('button', { name: 'Restart (1)' }).click();
	const dialog = page.getByRole('dialog', { name: 'Restart selected devices (2)' });
	await expect(dialog.getByRole('row', { name: /Unnamed device/ })).toContainText('Skipped');
	await expect(dialog.getByRole('row', { name: /Studio 3 meter/ })).toContainText('Ready');
	await dialog.getByRole('button', { name: 'Restart (1)' }).click();
	await expect(dialog.getByRole('row', { name: /Studio 3 meter/ })).toContainText(
		/Submitted \(revision \d+\)/
	);
	await dialog.getByRole('contentinfo').getByRole('button', { name: 'Close' }).click();
	await expect(bar).toBeHidden();

	await page.goto('/activity');
	const changes = page.getByRole('table', { name: 'Device changes' });
	await expect(changes.getByRole('row').nth(1)).toContainText('Studio 3 meter');
	await expect(changes.getByRole('row').nth(1)).toContainText('Restart');
});

test('an update keeps the previous version and configuration for rollback', async ({ page }) => {
	await signIn(page, ADMIN, detail(studio.nodeId));
	// The header's update goes straight to Nomad's plan for that version.
	await page.getByRole('button', { name: 'Update to 1.4.0' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText('Nomad can place the driver now')).toBeVisible();
	await expect(dialog.getByRole('radio')).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Update to 1.4.0' }).click();
	await expect(page.getByText(/^Update to 1\.4\.0 submitted/)).toBeVisible();
	const device = page.getByRole('region', { name: 'Details', exact: true });
	await expect(device).toContainText('Previous: 1.3.0');

	await page.getByRole('button', { name: 'More actions' }).click();
	await page.getByRole('menuitem', { name: 'Roll back to 1.3.0' }).click();
	await expect(dialog.getByRole('definition').first()).toHaveText(/1\.4\.0\s*changes to\s*1\.3\.0/);
	await dialog.getByRole('button', { name: 'Roll back to 1.3.0' }).click();
	await expect(page.getByText(/^Rollback to 1\.3\.0 submitted/)).toBeVisible();
	await expect(page.getByText('exampleco-meter 1.3.0')).toBeVisible();
	await expect(device).toContainText('Previous: 1.4.0');
});

test('a published update is downloaded from the device and then offered', async ({ page }) => {
	await stubUpdates(page, [
		{
			nodeId: control.nodeId,
			driverId: 'exampleco-meter',
			version: '1.4.0',
			availableVersion: '1.5.0'
		}
	]);
	const target = { driverId: 'exampleco-meter', version: '1.5.0' };
	const operation = {
		id: crypto.randomUUID(),
		kind: 'retain',
		target,
		startedAt: new Date().toISOString()
	};
	let downloaded = false;
	await page.route('**/api/v1/retained/exampleco-meter/1.5.0', async (route) => {
		expect(route.request().method()).toBe('PUT');
		downloaded = true;
		await route.fulfill({ status: 202, json: { ...operation, state: 'running' } });
	});
	await page.route('**/api/v1/operations', (route) =>
		route.fulfill({
			json: { operations: downloaded ? [{ ...operation, state: 'succeeded' }] : [] }
		})
	);
	await page.route(/\/api\/v1\/retained$/, async (route) => {
		const response = await route.fetch();
		const { releases } = (await response.json()) as { releases: unknown[] };
		const added = {
			...target,
			displayName: 'ExampleCo Meter',
			origin: 'maintainer',
			digest: 'sha256:abc'
		};
		await route.fulfill({ json: { releases: downloaded ? [...releases, added] : releases } });
	});

	// The fake manager never really downloads 1.5.0, so its plan is answered here.
	await page.route(`**/api/v1/deployments/${control.nodeId}/update?dryRun=true`, (route) =>
		route.fulfill({
			json: {
				preview: true,
				requested: 'running',
				image: `127.0.0.1:5480/driverhub/meter@sha256:${'c'.repeat(64)}`,
				currentRevision: 1,
				schedulable: true,
				placementFailures: []
			}
		})
	);
	await signIn(page, ADMIN, '/devices');
	await page.getByRole('button', { name: 'Actions for Control room meter' }).click();
	await page.getByRole('menuitem', { name: 'Update to 1.5.0…' }).click();
	await expect(page).toHaveURL(new RegExp(`/devices/${control.nodeId}`));
	await expect(page.getByRole('button', { name: 'Update to 1.5.0' })).toBeVisible();
	const dialog = page.getByRole('dialog', { name: 'Update Control room meter' });
	await expect(dialog).toContainText('Version 1.5.0 is published');
	await expect(dialog.getByRole('radio')).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Download 1.5.0' }).click();
	// Once downloaded, the dialog plans the update without a version list.
	await expect(dialog.getByText('Nomad can place the driver now')).toBeVisible();
	await expect(dialog.getByRole('definition').first()).toHaveText(/1\.4\.0\s*changes to\s*1\.5\.0/);
	await expect(dialog.getByRole('button', { name: 'Update to 1.5.0' })).toBeEnabled();
});

test('the version list stays available from the device details', async ({ page }) => {
	await signIn(page, ADMIN, detail(studio.nodeId));
	await page
		.getByRole('region', { name: 'Details', exact: true })
		.getByRole('button', { name: 'Change…' })
		.click();
	const dialog = page.getByRole('dialog', { name: 'Update Studio 3 meter' });
	await expect(dialog.getByRole('radio', { name: /1\.4\.0/ })).toBeChecked();
	await expect(dialog.getByRole('radio')).not.toHaveCount(0);
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'More actions' }).click();
	await page.getByRole('menuitem', { name: 'Change version…' }).click();
	await expect(dialog.getByRole('radio', { name: /1\.4\.0/ })).toBeVisible();
});

test('an update that needs new configuration is refused with the missing fields', async ({
	page
}) => {
	await signIn(page, ADMIN, detail(gateway.nodeId));
	await page.getByRole('button', { name: 'Update to 2.1.0' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByRole('alert')).toContainText('region is required');
	await expect(dialog.getByRole('button', { name: /Update to/ })).toHaveCount(0);

	// Back to the configuration the new version needs, starting from the current one.
	await dialog.getByRole('button', { name: 'Change configuration' }).click();
	await expect(dialog.getByLabel('Device host')).toHaveValue('gw-rack-b.site.example');
	await expect(dialog.getByLabel('port (optional)')).toHaveValue('9001');
	await expect(dialog.getByLabel('region')).toHaveAccessibleDescription(/Required\./);
	await dialog.getByLabel('region').fill('eu-north');
	await dialog.getByRole('button', { name: 'Preview update' }).click();
	// This fixture is pending placement: there is no running allocation to hand off.
	await expect(dialog.getByText(/Wait for a single confirmed running driver/)).toBeVisible();
	await dialog.getByRole('checkbox', { name: 'Use a direct update instead' }).check();
	await dialog.getByRole('button', { name: 'Update to 2.1.0' }).click();
	await expect(page.getByText(/^Update to 2\.1\.0 submitted/)).toBeVisible();
	const configuration = page.getByRole('region', { name: 'Configuration' });
	await expect(configuration).toContainText('eu-north');
	await expect(configuration).toContainText('9001');
});

test('a migrated device starts only once the original driver is confirmed stopped', async ({
	page
}) => {
	await signIn(page, ADMIN, detail(migrated.nodeId));
	await expect(page.getByText('Replaces external driver', { exact: true })).toBeVisible();
	const dialog = await openAction(page, 'Start');
	const start = dialog.getByRole('button', { name: 'Start', exact: true });
	await expect(start).toBeDisabled();
	await dialog.getByLabel('The original external driver for this device is stopped').check();
	await start.click();
	await expect(page.getByText(/^Start submitted/)).toBeVisible();
	await expect(page.getByText('Replaces external driver', { exact: true })).toBeHidden();
});

test('a change made elsewhere meanwhile is reported instead of overwritten', async ({ page }) => {
	await signIn(page, ADMIN, detail(studio.nodeId));
	const dialog = await openAction(page, 'Stop');
	await changeElsewhere(studio.nodeId, 'update', { version: '1.4.0' });
	await dialog.getByRole('button', { name: 'Stop', exact: true }).click();
	await expect(dialog.getByText(/changed after you opened this dialog/)).toBeVisible();
	await dialog.getByRole('button', { name: 'Review current state' }).click();
	await dialog.getByRole('button', { name: 'Stop', exact: true }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText(/^Stop submitted/)).toBeVisible();
	await expect(page.getByText('exampleco-meter 1.4.0')).toBeVisible();
});

test('naming a device changes neither the driver nor its revision', async ({ page }) => {
	await signIn(page, ADMIN, detail(studio.nodeId));
	const revision = page
		.getByRole('region', { name: 'Details', exact: true })
		.getByRole('definition')
		.last();
	const before = await revision.textContent();

	await page.getByRole('button', { name: 'Rename device' }).click();
	const dialog = page.getByRole('dialog', { name: 'Name this device' });
	await dialog.getByLabel('Device name').fill('   ');
	await dialog.getByRole('button', { name: 'Save name' }).click();
	await expect(dialog.getByText('Enter a name, or remove it.')).toBeVisible();
	await dialog.getByLabel('Device name').fill('  Studio 3 loudness meter ');
	await dialog.getByRole('button', { name: 'Save name' }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Studio 3 loudness meter');
	await expect(revision).toHaveText(before ?? '');

	await page.getByRole('button', { name: 'Rename device' }).click();
	await dialog.getByRole('button', { name: 'Remove name' }).click();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Unnamed device');
});

test('viewers see the same status, without any way to change a device', async ({
	page,
	request
}) => {
	const viewer = await createAccount(request, 'viewer');
	await signIn(page, viewer, detail(control.nodeId));
	await expect(statusOf(page)).toContainText('reported a failure');
	for (const name of ['Stop', 'Restart', 'More actions', 'Rename device'])
		await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
	await page.goto('/devices');
	await expect(page.getByRole('checkbox')).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Actions for/ })).toHaveCount(0);
});

test('unknown and unreadable devices are reported rather than left loading', async ({ page }) => {
	await signIn(page, ADMIN, detail('00000000-0000-4000-8000-000000000000'));
	await expect(page.getByRole('heading', { level: 1, name: 'Device not found' })).toBeVisible();
	await page.goto(detail('not-a-node-id'));
	await expect(page.getByRole('heading', { level: 1, name: 'Device not found' })).toBeVisible();

	await page.goto(detail(truck.nodeId));
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Truck 2 meter');
	await expect(page.getByTestId('device-state')).toHaveText('Runtime unavailable');
	await expect(page.getByRole('button', { name: 'Create stopped job' })).toHaveCount(0);
});

test('a slower browser clock keeps status fresh until the observation actually expires', async ({
	page
}) => {
	await page.clock.install({ time: Date.now() - 2_000 });
	let failRefresh = false;
	await page.route(`**/api/v1/deployments/${studio.nodeId}`, async (route) => {
		if (failRefresh) {
			await route.abort();
			return;
		}
		const response = await route.fetch();
		const body = (await response.json()) as ResponseBody<'/deployments/{nodeId}', 'get'>;
		body.deviceConnection = { state: 'connected', observedAt: body.asOf };
		await route.fulfill({ response, json: body });
	});
	await signIn(page, ADMIN, detail(studio.nodeId));
	await expect(page.getByTestId('device-state')).toHaveText('Running');
	await expect(cellOf(page, 'control')).toContainText('Passing');
	await expect(statusOf(page).locator('[data-condition="device-connection"]')).toContainText(
		'Connected'
	);

	failRefresh = true;
	await page.clock.fastForward(31_000);
	await expect(page.getByTestId('device-state')).toHaveText('Last status observation expired');
	await expect(cellOf(page, 'allocation')).toContainText('Unknown');
	await expect(cellOf(page, 'control')).toContainText('No result');
});

for (const colorScheme of ['light', 'dark'] as const) {
	test.describe(`${colorScheme} theme`, () => {
		test.use({ colorScheme });

		test('deployment pages meet WCAG 2.2 AA', async ({ page }) => {
			await signIn(page, ADMIN, '/devices');
			await expect(page.getByRole('table', { name: 'Devices' })).toBeVisible();
			expect(await accessibilityViolations(page)).toEqual([]);

			await page.goto(detail(gateway.nodeId));
			expect(await accessibilityViolations(page)).toEqual([]);
			await page.getByRole('tab', { name: /Scheduler evaluations/ }).click();
			await expect(page.getByRole('table', { name: 'Scheduler evaluations' })).toBeVisible();
			expect(await accessibilityViolations(page)).toEqual([]);

			await openAction(page, 'Stop');
			expect(await accessibilityViolations(page)).toEqual([]);
		});
	});
}
