import { expect, test } from '@playwright/test';
import { ADMIN, FAKE_NOMAD_URL } from '../environment.mjs';
import { signIn } from '../support';
import { DEVICES, resetCluster, stubUpdates } from './fixture';

const { studio, spare, control } = DEVICES;

test.beforeEach(async ({ page }) => {
	await resetCluster();
	await stubUpdates(page);
});

test('purging the runtime leaves the same device accessible and recoverable stopped', async ({
	page
}) => {
	const purge = await fetch(`${FAKE_NOMAD_URL}/v1/job/driverhub-${studio.nodeId}?purge=true`, {
		method: 'DELETE'
	});
	expect(purge.ok).toBe(true);
	await signIn(page, ADMIN, '/devices');
	const row = page
		.getByRole('row')
		.filter({ has: page.getByRole('link', { name: 'Studio 3 meter' }) });
	await expect(row).toContainText('Job missing');
	await row.getByRole('link', { name: 'Studio 3 meter' }).click();
	await expect(page).toHaveURL(`/devices/${studio.nodeId}`);
	await page.getByRole('button', { name: 'Create stopped job' }).click();
	await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
});

test('a stopped device is deleted after typing its name, and the list reports it', async ({
	page
}) => {
	await signIn(page, ADMIN, `/devices/${spare.nodeId}`);
	await page.getByRole('button', { name: 'More actions' }).click();
	await page.getByRole('menuitem', { name: 'Delete device…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Delete Unnamed device' });
	await expect(dialog).toContainText(`nomad/jobs/driverhub-${spare.nodeId}`);
	const confirm = dialog.getByRole('button', { name: 'Delete device' });
	await expect(confirm).toBeDisabled();
	// Unnamed, so the first block of its node ID is typed instead.
	await dialog
		.getByLabel(`Type ${spare.nodeId.slice(0, 8)} to confirm`)
		.fill(spare.nodeId.slice(0, 8));
	await confirm.click();
	await expect(page).toHaveURL('/devices');
	await expect(page.getByText('Unnamed device was deleted')).toBeVisible();
	await expect(page.getByRole('table', { name: 'Devices' }).getByRole('row')).toHaveCount(6);
	await page.goto(`/devices/${spare.nodeId}`);
	await expect(page.getByRole('heading', { level: 1, name: 'Device not found' })).toBeVisible();
});

test('a running device cannot be deleted until it is stopped', async ({ page }) => {
	await signIn(page, ADMIN, `/devices/${studio.nodeId}`);
	await page.getByRole('button', { name: 'More actions' }).click();
	await page.getByRole('menuitem', { name: 'Delete device…' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText('Stop the device first')).toBeVisible();
	await expect(dialog.getByRole('textbox')).toHaveCount(0);
	await expect(dialog.getByRole('button', { name: 'Delete device' })).toBeDisabled();
});

test('with shared writers on, deletion is explained and refused before anything is typed', async ({
	page
}) => {
	await signIn(page, ADMIN, '/environment/nomad?tab=configuration');
	const jobs = page.getByRole('region', { name: 'Nomad jobs', exact: true });
	await jobs.getByLabel("Other tools also change Hub's jobs").check();
	await jobs.getByRole('button', { name: 'Save' }).click();
	await expect(
		page
			.getByRole('region', { name: /Notifications/ })
			.getByText('Saved. New jobs and device pages use these values.')
	).toBeVisible();

	await page.goto(`/devices/${spare.nodeId}`);
	await page.getByRole('button', { name: 'More actions' }).click();
	await page.getByRole('menuitem', { name: 'Delete device…' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText('Deleting is turned off on this site')).toBeVisible();
	await expect(dialog.getByRole('textbox')).toHaveCount(0);
	await expect(dialog.getByRole('button', { name: 'Delete device' })).toBeDisabled();
	await dialog.getByRole('link', { name: 'Open Nomad job settings' }).click();
	await expect(jobs.getByLabel("Other tools also change Hub's jobs")).toBeChecked();
});

test('a release that devices still use is not removed, and they are named', async ({ page }) => {
	await signIn(page, ADMIN, '/drivers/exampleco-meter/1.4.0');
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('ExampleCo Meter 1.4.0');
	await page.getByRole('tab', { name: /Devices/ }).click();
	await expect(page.getByRole('table', { name: 'Devices' })).toContainText('Control room meter');
	await page.getByRole('button', { name: 'Remove…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('button', { name: 'Remove release' }).click();
	await expect(dialog.getByText('Devices still need this release:')).toBeVisible();
	await expect(dialog.getByRole('link', { name: 'Control room meter' })).toBeVisible();
	await expect(dialog).toContainText('runs it');
});

test('the command palette jumps to a device or a release by name', async ({ page }) => {
	await signIn(page, ADMIN, '/');
	await page.getByRole('button', { name: /Search or jump to/ }).click();
	await page.getByPlaceholder('Type a page or an action').fill('control room');
	await page.getByRole('option', { name: /Control room meter/ }).click();
	await expect(page).toHaveURL(`/devices/${control.nodeId}`);

	await page.keyboard.press('Control+k');
	await page.getByPlaceholder('Type a page or an action').fill('acme 2.1.0');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL('/drivers/acme-gateway/2.1.0');
	await page.getByRole('tab', { name: /Inputs/ }).click();
	await expect(page.getByRole('table', { name: 'Inputs' })).toContainText('region');
});
