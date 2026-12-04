import { expect, test } from '@playwright/test';
import type { Site } from '../src/lib/site/settings';
import { ADMIN, BASE_URL, SERVICE_TOKEN } from './environment.mjs';
import { signIn } from './support';

test('administrators find the environment and administration in the side navigation', async ({
	page
}) => {
	await signIn(page, ADMIN);
	const nav = page.getByRole('navigation', { name: 'Main' });
	const environment = nav.getByRole('list', { name: 'Environment' });
	for (const name of ['Nomad', 'VideoIPath'])
		await expect(environment.getByRole('link', { name })).toBeVisible();
	const administration = nav.getByRole('list', { name: 'Administration' });
	for (const name of ['Users', 'API tokens', 'Settings', 'About'])
		await expect(administration.getByRole('link', { name })).toBeVisible();
});

test('Nomad settings distinguish the Hub download address from the optional Nomad web link', async ({
	page
}) => {
	await signIn(page, ADMIN, '/environment/nomad');
	const images = page.getByRole('region', { name: 'Image distribution' });
	await expect(images).toContainText('Not set up');
	await expect(images).toContainText('Starts automatically when you save the Nomad connection.');

	// The configuration is one step away, behind Edit.
	await page.getByRole('button', { name: 'Edit configuration' }).click();
	await expect(page).toHaveURL('/environment/nomad?tab=configuration');
	await expect(page.getByLabel('Hub download address')).toBeEmpty();
	const jobs = page.getByRole('region', { name: 'Nomad jobs' });
	const override = jobs.getByRole('checkbox', {
		name: 'Use a different address for the Nomad web interface'
	});
	const ui = jobs.getByLabel('Nomad web interface', { exact: true });
	await expect(ui).toHaveCount(0);
	await override.check();
	const saved = page
		.getByRole('region', { name: /Notifications/ })
		.getByText('Nomad job settings saved.');
	await ui.fill('http://nomad.site.example/ui');
	await jobs.getByRole('button', { name: 'Save' }).click();
	await expect(jobs.getByText('Enter an HTTP or HTTPS address without a path')).toBeVisible();
	await ui.fill('http://nomad.site.example:4646/');
	await jobs.getByRole('button', { name: 'Save' }).click();
	await expect(saved).toBeVisible();
	await page.reload();
	await expect(ui).toHaveValue('http://nomad.site.example:4646');

	await override.uncheck();
	await jobs.getByRole('button', { name: 'Save' }).click();
	await expect(saved).toBeVisible();
	await expect(ui).toHaveCount(0);
});

test('a saved VideoIPath endpoint can be checked without a Nomad cluster or drivers', async ({
	page
}) => {
	const endpoint = 'wss://vip.site.example/x-driver/v1';
	await page.route('**/api/v1/site', async (route) => {
		const response = await route.fetch();
		const site = (await response.json()) as Site;
		await route.fulfill({
			json: {
				...site,
				videoipath: {
					...site.videoipath,
					url: endpoint,
					tokenMode: 'shared',
					tokenConfigured: true
				}
			}
		});
	});
	let missing = false;
	const fresh: boolean[] = [];
	await page.route('**/api/v1/integrations/videoipath*', (route) => {
		fresh.push(new URL(route.request().url()).searchParams.get('fresh') === 'true');
		return route.fulfill({
			json: {
				observedAt: new Date().toISOString(),
				state: missing ? 'not_found' : 'auth_required',
				httpStatus: missing ? 404 : 401
			}
		});
	});
	await signIn(page, ADMIN, '/environment/videoipath');
	const state = page.getByTestId('videoipath-state');
	await expect(state).toHaveText('Driver endpoint reachable');
	await expect(page.getByRole('list', { name: 'Status' })).toContainText(endpoint);
	missing = true;
	await expect(state).not.toHaveText('Driver endpoint reachable', { timeout: 10000 });
	missing = false;
	await page.getByRole('button', { name: 'Check again' }).click();
	await expect(state).toHaveText('Driver endpoint reachable');
	// Opening the page shares the pollers' recent probe; "Check again" asks for a new one.
	expect(fresh[0]).toBe(false);
	expect(fresh).toContain(true);
});

test('an API token is shown once, acts with its role, and stops working when revoked', async ({
	page,
	playwright
}) => {
	const name = `Monitoring ${Date.now().toString(36)}`;
	await signIn(page, ADMIN, '/settings/api-tokens');
	// The e2e manager also starts with the emergency token.
	await expect(page.getByText('The emergency administrator token is set')).toBeVisible();

	await page.getByRole('button', { name: 'Create token' }).click();
	const dialog = page.getByRole('dialog', { name: 'Create an API token' });
	await dialog.getByLabel('Name').fill(name);
	await dialog.getByLabel('Viewer').check();
	await dialog.getByRole('button', { name: 'Create token' }).click();
	const shown = page.getByRole('dialog', { name: 'Copy the token now' });
	const token = (await shown.locator('code').textContent())?.trim() ?? '';
	expect(token).toMatch(/^dh_[\w-]{43}$/);
	await shown.getByRole('button', { name: 'Done' }).click();
	await expect(page.getByText(`Token ${name} was created`)).toBeVisible();
	const row = page.getByRole('row', { name: new RegExp(name) });
	await expect(row).toContainText('Viewer');
	await expect(row).toContainText(`by ${ADMIN.username}`);
	await expect(page.getByText(token)).toHaveCount(0);

	const script = await playwright.request.newContext({
		baseURL: BASE_URL,
		extraHTTPHeaders: { Authorization: `Bearer ${token}` }
	});
	const capabilities = (await (await script.get('/api/v1/capabilities')).json()) as {
		access: string;
	};
	expect(capabilities.access).toBe('viewer');
	expect((await script.get('/api/v1/api-tokens')).status()).toBe(403);

	await page.getByRole('button', { name: 'Create token' }).click();
	await dialog.getByLabel('Name').fill(name.toUpperCase());
	await dialog.getByRole('button', { name: 'Create token' }).click();
	await expect(dialog.getByText('A token with this name already exists.')).toBeVisible();
	await dialog.getByRole('button', { name: 'Cancel' }).click();

	await row.getByRole('button', { name: `Revoke ${name}` }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Revoke token' }).click();
	await expect(page.getByText(`Token ${name} was revoked`)).toBeVisible();
	await expect(row).toHaveCount(0);
	expect((await script.get('/api/v1/capabilities')).status()).toBe(401);
	await script.dispose();
});

test('Advanced lists the startup settings and where each comes from, without secrets', async ({
	page
}) => {
	await signIn(page, ADMIN, '/settings/advanced');
	await page.getByRole('tab', { name: /Startup settings/ }).click();
	const table = page.getByRole('table', { name: 'Startup settings' });
	const dataDir = table.getByRole('row', { name: /DRIVER_HUB_DATA_DIR/ });
	await expect(dataDir).toContainText('Data directory');
	await expect(dataDir).toContainText('Set in the environment');
	await expect(table.getByRole('row', { name: /DRIVER_HUB_SITE_KEY_FILE/ })).toContainText(
		'Default'
	);
	await expect(table.getByRole('row', { name: /DRIVER_HUB_ADMIN_TOKEN/ })).toContainText(
		'Set (not shown)'
	);
	await expect(page.getByText(SERVICE_TOKEN)).toHaveCount(0);

	await page.getByRole('button', { name: 'Edit configuration' }).click();
	const features = page.getByRole('region', { name: 'Features' });
	const timings = features.getByLabel('Request timings');
	await timings.check();
	await features.getByRole('button', { name: 'Save' }).click();
	const saved = page
		.getByRole('region', { name: /Notifications/ })
		.getByText('Saved.', { exact: true });
	await expect(saved).toBeVisible();
	await page.reload();
	await expect(timings).toBeChecked();
	await timings.uncheck();
	await features.getByRole('button', { name: 'Save' }).click();
	await expect(saved).toBeVisible();
});
