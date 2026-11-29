import { accessibilityViolations } from '../accessibility';
import { expect, test, type Page } from '@playwright/test';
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
	return page.getByRole('region', { name: 'Conditions' });
}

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
	await expect(cell(/Studio 3 meter/, 'control')).toHaveText('Passing');
	await expect(cell(/Studio 3 meter/, 'inventory')).toHaveText('Unknown');
	await expect(row(/Studio 3 meter/)).toContainText('Update 1.4.0 ready');
	await expect(row(/Studio 3 meter/)).toContainText(/nomad-client-\d/);
	await expect(cell(/Control room meter/, 'state')).toHaveText('Running');
	await expect(cell(/Control room meter/, 'control')).toHaveText('Failing');
	await expect(row(/Control room meter/)).toContainText('1.5.0 published');
	await expect(cell(/Rack B gateway/, 'state')).toHaveText('Starting');
	await expect(cell(/Rack B gateway/, 'control')).toHaveText('No check');
	await expect(cell(/Truck 2 meter/, 'state')).toHaveText('Runtime unavailable');
	await expect(row(/Edit suite meter/)).toContainText('Replaces external driver');
	await expect(cell(/Unnamed device/, 'state')).toHaveText('Stopped');

	await page.getByRole('radio', { name: /Needs attention/ }).click();
	await expect(rows).toHaveCount(3);
	await expect(page).toHaveURL('/?show=attention');
	await page.getByLabel('Filter devices').fill('truck');
	await expect(rows).toHaveCount(2);
	await expect(page.getByText('Showing 1 of 6')).toBeVisible();

	await page.reload();
	await expect(page.getByLabel('Filter devices')).toHaveValue('truck');
	await expect(page.getByRole('radio', { name: /Needs attention/ })).toBeChecked();
	await page.getByLabel('Filter devices').fill('no such device');
	await page.getByRole('button', { name: 'Show all devices' }).click();
	await expect(rows).toHaveCount(7);
	await expect(page).toHaveURL('/');
});

test('a device explains each step to control and shows its Nomad history', async ({ page }) => {
	await signIn(page, ADMIN);
	await page.getByRole('link', { name: 'Rack B gateway' }).click();
	await expect(page).toHaveURL(detail(gateway.nodeId));
	await expect(page.getByRole('heading', { level: 1, name: 'Rack B gateway' })).toBeVisible();

	await expect(page.getByTestId('device-state')).toHaveText('Starting');
	const status = statusOf(page);
	await expect(status).toContainText(/Placed on nomad-client-\d, but not running yet \(pending\)/);
	await expect(status.getByRole('row', { name: /Control check/ })).toContainText('No check');
	const deviceStatus = status.getByRole('row', { name: /VideoIPath Inventory/ });
	await expect(deviceStatus).toContainText('Could not verify');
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

	await page.getByRole('tab', { name: /Scheduler evaluations/ }).click();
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
	const failure = page.getByTestId('failure-reason');
	await expect(failure).toContainText(
		'Driver Failure: Failed to start container: exec: "/usr/local/bin/driver": no such file or directory'
	);
	await expect(failure.getByRole('link', { name: 'Nomad logs' })).toHaveAttribute(
		'href',
		/\/ui\/allocations\/.+\/driver\/logs/
	);
	await expect(statusOf(page).getByRole('row', { name: /Allocation/ })).toContainText(
		'Driver Failure'
	);

	await failure.getByRole('button', { name: 'Show task events' }).click();
	await expect(page).toHaveURL(`${detail(studio.nodeId)}?tab=allocations`);
	const events = page.getByRole('table', { name: 'Allocations' }).locator('.events');
	await expect(events).toBeVisible();
	await expect(events).toContainText('Not Restarting');
	await expect(events).toContainText('Task received by client');
});

test('an administrator stops and starts a driver, reviewing Nomad’s plan first', async ({
	page
}) => {
	await signIn(page, ADMIN, detail(studio.nodeId));

	let dialog = await openAction(page, 'Stop');
	await expect(dialog.getByRole('definition').nth(1)).toHaveText(/Running\s*changes to\s*Stopped/);
	await expect(dialog).toContainText('VideoIPath loses control of this device');
	await dialog.getByRole('button', { name: 'Stop driver' }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText(/^Stop submitted \(revision \d+\)$/)).toBeVisible();
	await expect(page.getByTestId('device-state')).toHaveText('Stopped');
	await expect(statusOf(page)).toContainText(
		'No allocation is wanted while the device is stopped.'
	);

	dialog = await openAction(page, 'Start');
	await expect(dialog.getByText('Nomad can place the driver now')).toBeVisible();
	await dialog.getByRole('button', { name: 'Start driver' }).click();
	await expect(page.getByText(/^Start submitted \(revision \d+\)$/)).toBeVisible();
	await expect(statusOf(page)).toContainText(/Running on nomad-client-\d\./);
	await expect(statusOf(page)).toContainText('reported VideoIPath and the device connected');

	dialog = await openAction(page, 'Restart');
	await expect(dialog).toContainText('same version, same configuration');
	await dialog.getByRole('button', { name: 'Restart driver' }).click();
	await expect(page.getByText(/^Restart submitted \(revision \d+\)$/)).toBeVisible();

	// Every change is in the device's event log, newest first, with who made it.
	await page.getByRole('tab', { name: /Events/ }).click();
	const events = page.getByRole('table', { name: 'Device changes' }).getByRole('row');
	await expect(events.nth(1)).toContainText('Restart');
	await expect(events.nth(1)).toContainText(ADMIN.username);
	await expect(events.nth(1)).toContainText('Submitted');
	await expect(events.nth(2)).toContainText('Start');
	await expect(events.nth(3)).toContainText('Stop');
});

test('selected devices are restarted together, each after its own plan', async ({ page }) => {
	await signIn(page, ADMIN, '/');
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
	await expect(dialog).toContainText('Changes made on the device itself are not undone');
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
	await signIn(page, ADMIN, '/');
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
	const start = dialog.getByRole('button', { name: 'Start driver' });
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
	await dialog.getByRole('button', { name: 'Stop driver' }).click();
	await expect(dialog.getByText(/changed after you opened this preview/)).toBeVisible();
	await dialog.getByRole('button', { name: 'Review current state' }).click();
	await expect(dialog).toContainText('1.4.0');
	await expect(dialog.getByRole('button', { name: 'Stop driver' })).toBeEnabled();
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

test('viewers can preview changes, but not apply them or rename devices', async ({
	page,
	request
}) => {
	const viewer = await createAccount(request, 'viewer');
	await signIn(page, viewer, detail(control.nodeId));
	await expect(statusOf(page)).toContainText('reported a failure');
	const dialog = await openAction(page, 'Preview stop');
	await expect(dialog).toContainText('You can preview changes; an administrator applies them.');
	await expect(dialog.getByRole('button', { name: 'Stop driver' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('button', { name: 'Rename device' })).toHaveCount(0);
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

for (const colorScheme of ['light', 'dark'] as const) {
	test.describe(`${colorScheme} theme`, () => {
		test.use({ colorScheme });

		test('deployment pages meet WCAG 2.2 AA', async ({ page }) => {
			await signIn(page, ADMIN, '/');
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
