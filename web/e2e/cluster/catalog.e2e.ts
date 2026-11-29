import { expect, test } from '@playwright/test';
import { ADMIN } from '../environment.mjs';
import { signIn } from '../support';
import { resetCluster, stubUpdates } from './fixture';

test('a retained release works without GitHub and stages a new stopped device after review', async ({
	page
}) => {
	await resetCluster();
	await page.addInitScript(() => Object.defineProperty(crypto, 'randomUUID', { value: undefined }));
	await stubUpdates(page);
	await page.route('**/api/v1/releases?*', (route) =>
		route.fulfill({ status: 403, json: { error: 'Upstream unavailable', code: 'upstream' } })
	);
	await signIn(page, ADMIN, '/drivers');
	await expect(page.getByText('Upstream unavailable')).toBeVisible();
	const row = page
		.getByRole('row')
		.filter({ hasText: 'exampleco-meter' })
		.filter({ hasText: '1.4.0' });
	await row.getByRole('link', { name: 'ExampleCo Meter' }).click();
	await page.getByRole('tab', { name: /Versions/ }).click();
	await page.getByRole('link', { name: '1.4.0', exact: true }).click();
	await expect(page).toHaveURL('/drivers/exampleco-meter/1.4.0');
	await page.getByRole('tab', { name: /Inputs/ }).click();
	await expect(page.getByRole('table', { name: 'Inputs' })).toContainText('deviceCredential');
	await page.getByRole('link', { name: 'New device' }).click();
	const form = page.getByRole('main');
	await form.getByLabel('Device name').fill('Catalog test meter');
	await expect(form.getByLabel('Poll seconds')).toBeHidden();
	await form.getByLabel('Device host').fill('meter.example');
	await form.getByLabel('Device credential').fill('meter_token');
	await form.getByText('Optional settings').click();
	await form.getByLabel('Poll seconds').fill('13');
	await form.getByLabel('Start after creating').uncheck();
	// A device that needs a secret first is reviewed before it is created.
	await form.getByRole('button', { name: 'Create device' }).click();
	const review = page.getByRole('dialog', { name: 'Create Catalog test meter' });
	await expect(review).toContainText('Before starting');
	await expect(review).toContainText('Keep it stopped');
	await expect(review.getByText('Node ID', { exact: true })).toBeVisible();
	await expect(review).toContainText('meter_token');
	await review.getByRole('button', { name: 'Create device' }).click();
	await expect(page).toHaveURL(/\/devices\/[0-9a-f-]{36}$/);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Catalog test meter');
	await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
	await expect(page.getByLabel('New value for meter_token')).toBeVisible();
});

test('an external driver is replaced under its existing node ID, after its inputs are checked', async ({
	page
}) => {
	await resetCluster();
	await stubUpdates(page);
	await page.route('**/api/v1/releases?*', (route) => route.fulfill({ json: { releases: [] } }));
	const nodeId = crypto.randomUUID();
	await signIn(page, ADMIN, '/drivers');
	await page.getByRole('button', { name: 'Actions for ExampleCo Meter' }).click();
	await page.getByRole('menuitem', { name: 'New device with 1.4.0' }).click();
	const form = page.getByRole('main');
	await form.getByLabel('Take over an existing node ID').check();
	await form.getByRole('button', { name: 'Create device' }).click();
	await expect(form.getByLabel('Device name')).toHaveAccessibleDescription(
		'Enter a name for the device.'
	);
	await expect(form.getByText('Enter the node ID.')).toBeVisible();
	await form.getByLabel('Device name').fill('Replacement meter');
	await form.getByLabel('Node ID of the existing driver').fill(nodeId);
	await form.getByRole('button', { name: 'Create device' }).click();
	await expect(form.getByLabel('Device host')).toHaveAccessibleDescription(/Required\./);
	await form.getByLabel('Device host').fill('meter-edit2.site.example');
	await form.getByLabel('Device credential').fill('not a key name');
	await form.getByRole('button', { name: 'Create device' }).click();
	await expect(form.getByLabel('Device credential')).toHaveAccessibleDescription(
		/letters, digits and underscores/
	);
	await form.getByLabel('Device credential').fill('device_token');
	await form.getByText('Optional settings').click();
	await form.getByLabel('Poll seconds').fill('99');
	await form.getByRole('button', { name: 'Create device' }).click();
	await expect(form.getByLabel('Poll seconds')).toHaveAccessibleDescription(
		/Outside the allowed range/
	);
	await form.getByLabel('Poll seconds').fill('');
	await form.getByRole('button', { name: 'Create device' }).click();
	const review = page.getByRole('dialog', { name: 'Create Replacement meter' });
	await expect(review).toContainText(nodeId);
	await expect(review).toContainText('Stop the original external driver.');
	await review.getByRole('button', { name: 'Create device' }).click();
	await expect(page).toHaveURL(`/devices/${nodeId}`);
	await expect(page.getByText('Replaces external driver')).toBeVisible();
});

test('a downloaded driver goes from the published catalog to a live deployment result', async ({
	page
}) => {
	await resetCluster();
	await page.route('**/api/v1/releases?*', (route) =>
		route.fulfill({
			json: { releases: [{ driverId: 'acme-gateway', version: '2.0.1', prerelease: false }] }
		})
	);
	await signIn(page, ADMIN, '/drivers');
	await page.getByRole('link', { name: 'Acme Gateway', exact: true }).click();
	await page.getByRole('tab', { name: /Versions/ }).click();
	await page
		.getByRole('row', { name: /2\.0\.1/ })
		.getByRole('link', { name: 'New device' })
		.click();
	const form = page.getByRole('main');
	await form.getByLabel('Device name').fill('Gateway');
	await expect(form.getByLabel('port (optional)')).toBeHidden();
	await form.getByLabel('Device host').fill('gateway.site.example');
	// Nothing to do before it starts, so Nomad's accepted plan is applied at once.
	await form.getByRole('button', { name: 'Create and start' }).click();
	await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
	await expect(page.getByRole('table', { name: 'Allocations' })).toBeHidden();
});
