import { expect, test } from '@playwright/test';
import { ADMIN, FAKE_NOMAD_URL, SERVICE_TOKEN } from '../environment.mjs';
import type { Site } from '../../src/lib/site/settings';
import { signIn } from '../support';
import { deleteDeployment, stageWithSite } from './fixture';

test('editing a shared-token endpoint saves without resending the credential', async ({ page }) => {
	await signIn(page, ADMIN, '/environment/videoipath?tab=configuration');
	await page.getByLabel('VideoIPath address').fill('https://vip.example.test:8443');
	await page.getByRole('radio', { name: /One shared token/ }).check();
	await page.getByLabel('Shared token', { exact: true }).fill('fixture-shared-key');
	const save = page.getByRole('button', { name: 'Save', exact: true });
	await save.click();
	await expect(save).toBeDisabled();
	await page.getByLabel('VideoIPath address').fill('https://vip.example.test:9443');
	const response = page.waitForResponse(
		(r) => r.request().method() === 'PUT' && r.url().endsWith('/site/videoipath')
	);
	await save.click();
	const result = await response;
	expect(result.ok()).toBe(true);
	expect(result.request().postDataJSON()).not.toHaveProperty('token');
	await expect(save).toBeDisabled();
});

test('the Nomad page reports the connection and saves only after reaching the leader', async ({
	page
}) => {
	await signIn(page, ADMIN, '/environment/nomad');
	await expect(page.getByTestId('nomad-state')).toHaveText('Connected');
	await page.getByRole('tab', { name: 'Configuration' }).click();
	const form = page.locator('form').filter({ has: page.getByLabel('Address', { exact: true }) });
	await expect(form.getByLabel('Address', { exact: true })).toHaveValue(FAKE_NOMAD_URL);
	// The fake cluster has ACLs disabled, so no token is saved and none can be kept.
	await expect(form.getByLabel('Keep the saved token')).toBeDisabled();
	await expect(form.getByLabel('No token')).toBeChecked();
	await form.getByLabel('Address', { exact: true }).fill('nomad.site.example/ui');
	await form.getByRole('button', { name: 'Check and save' }).click();
	await expect(form.getByText('Enter a host name, IP address or http(s) URL')).toBeVisible();

	await form.getByLabel('Address', { exact: true }).fill(FAKE_NOMAD_URL);
	await form.getByLabel('Namespace', { exact: true }).fill('driverhub');
	await expect(page.getByRole('button', { name: 'Save job settings' })).toBeDisabled();
	await form.getByLabel('Hub download address').fill('hub.site.example');
	await form.getByLabel('Datacenters').fill('dc1, dc2');
	await form.getByRole('button', { name: 'Check and save' }).click();
	const saved = page
		.getByRole('region', { name: /Notifications/ })
		.getByText('Connection saved. New driver jobs use namespace driverhub.');
	await expect(saved).toBeVisible();
	await page.reload();
	await expect(form.getByLabel('Namespace', { exact: true })).toHaveValue('driverhub');
	await expect(form.getByLabel('Datacenters')).toHaveValue('dc1, dc2');
	await expect(form.getByLabel('Hub download address')).toHaveValue('hub.site.example');

	await form.getByLabel('Namespace', { exact: true }).fill('default');
	await form.getByLabel('Datacenters').fill('dc1');
	await form.getByRole('button', { name: 'Check and save' }).click();
	await expect(
		page.getByText('Connection saved. New driver jobs use namespace default.')
	).toBeVisible();
	await expect(form.getByLabel('Datacenters')).toHaveValue('dc1');
});

test('Save changes just the Nomad IP without requesting a token or a reachable cluster', async ({
	page,
	request
}) => {
	const headers = { Authorization: `Bearer ${SERVICE_TOKEN}` };
	const settings = async () =>
		(await (await request.get('/api/v1/site', { headers })).json()) as Site;
	const update = async (fields: Record<string, unknown>) => {
		const response = await request.put('/api/v1/site/nomad', {
			headers,
			data: { revision: (await settings()).revision, ...fields }
		});
		expect(response.ok()).toBe(true);
	};
	const initial = await settings();
	await update({ token: 'e2e-acl', plainHttp: true });
	try {
		const before = await settings();
		await signIn(page, ADMIN, '/environment/nomad?tab=configuration');
		const address = page.getByLabel('Address', { exact: true });
		await address.fill('192.0.2.14');
		await expect(page.getByLabel('Keep the saved token')).toBeChecked();
		const moved = FAKE_NOMAD_URL.replace('127.0.0.1', '192.0.2.14');
		const command = page.getByText(
			`docker compose exec -T manager node /app/tools/nomad-origin.mjs approve '${FAKE_NOMAD_URL}' '${moved}'`,
			{ exact: true }
		);
		await expect(command).toBeVisible();
		const saved = page.waitForResponse(
			(r) => r.request().method() === 'PUT' && r.url().endsWith('/site/nomad')
		);
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		const response = await saved;
		expect(response.ok()).toBe(true);
		expect(response.request().postDataJSON()).toEqual({
			address: '192.0.2.14',
			revision: before.revision,
			sameCluster: true,
			saveOnly: true
		});
		await page.reload();
		await expect(address).toHaveValue(moved);
		await expect(page.getByTestId('nomad-state')).toHaveText('Address approval required');
		await expect(command).toBeVisible();
		expect((await settings()).nomad).toEqual({ ...before.nomad, address: moved });
	} finally {
		await update({
			address: FAKE_NOMAD_URL,
			sameCluster: true,
			token: null,
			plainHttp: initial.nomad.plainHttp
		});
	}
});

test('per-device tokens are added to a pool, and assignments show which device holds one', async ({
	page
}) => {
	await signIn(page, ADMIN, '/environment/videoipath?tab=configuration');
	const form = page.locator('form').filter({ has: page.getByLabel('VideoIPath address') });
	await form.getByLabel('VideoIPath address').fill('vip.site.example');
	await expect(form.getByLabel('Use TLS (secure WebSocket)')).toBeChecked();
	await form.getByLabel('Use TLS (secure WebSocket)').uncheck();
	await expect(
		form.getByText('Drivers will connect to ws://vip.site.example/x-driver/v1.')
	).toBeVisible();
	await form.getByLabel('Use TLS (secure WebSocket)').check();
	await expect(
		form.getByText('Drivers will connect to wss://vip.site.example/x-driver/v1.')
	).toBeVisible();
	const tokens = Array.from({ length: 3 }, (_, i) => `e2e-token-${Date.now()}-${i}`);
	await form.getByRole('radio', { name: /One token per device/ }).check();
	const add = form.getByRole('button', { name: 'Add tokens' });
	if (await add.isVisible()) await add.click();
	await form.getByLabel(/^Tokens/).fill(`${tokens.join('\n')}\n${tokens[0]}`);
	await expect(form.getByText('3 token(s) to add.')).toBeVisible();
	await form.getByLabel('Reader username').fill('test-reader');
	await form.getByLabel('Reader password').fill('test-reader-credential');
	await page.route('**/api/v1/integrations/videoipath*', (route) =>
		route.fulfill({
			json: {
				observedAt: new Date().toISOString(),
				state: 'unreachable',
				httpStatus: null
			}
		})
	);
	await form.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(
		page
			.getByRole('region', { name: /Notifications/ })
			.getByText('VideoIPath settings saved. Tokens added: 3.')
	).toBeVisible();
	await expect(page.getByText(/could not reach|timed out/)).toBeVisible();
	await expect(form.getByLabel('Reader username')).toHaveValue('test-reader');
	await expect(form.getByLabel('Reader password')).toHaveValue('');
	// Saving again with nothing new is not offered.
	await expect(form.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
	await page.getByRole('tab', { name: 'Overview' }).click();
	await expect(page.getByRole('region', { name: 'Connection' })).toContainText(
		'wss://vip.site.example/x-driver/v1'
	);
	// The pool's capacity is status, so it is in the status strip rather than under Connection.
	const poolCell = page.getByRole('listitem').filter({ hasText: 'Driver tokens' });
	await expect(poolCell).toContainText(/\d+ available/);
	await expect(poolCell).toContainText(/\d+ assigned/);
	await expect(page.getByRole('region', { name: 'Connection' })).not.toContainText('assigned');

	// Staging a device that uses the site reserves a token for it.
	const nodeId = await stageWithSite('VideoIPath pool meter');
	await page.goto('/environment/videoipath?tab=tokens');
	const row = page
		.getByRole('table', { name: 'Token pool' })
		.getByRole('row', { name: /VideoIPath pool meter/ });
	await expect(row).toBeVisible();
	await expect(row.getByRole('code')).toHaveText(/^[0-9a-f]{16}…$/);

	// An unused token is removed; the reserved one only once its device is deleted.
	const pool = page.getByRole('table', { name: 'Token pool' });
	const unused = pool.getByRole('row', { name: /Unused/ });
	const before = await unused.count();
	await unused
		.first()
		.getByRole('button', { name: /^Remove token/ })
		.click();
	await page.getByRole('dialog').getByRole('button', { name: 'Remove token' }).click();
	await expect(page.getByText(/^Token [0-9a-f]{16}… was removed from the pool$/)).toBeVisible();
	await expect(unused).toHaveCount(before - 1);
	await expect(row.getByRole('button', { name: /^Remove token/ })).toHaveCount(0);

	await deleteDeployment(nodeId);
	await page.goto('/environment/videoipath?tab=tokens');
	const released = pool.getByRole('row', { name: /Reserved for a deleted device/ });
	await released.getByRole('button', { name: /^Remove token/ }).click();
	await expect(page.getByRole('dialog')).toContainText(
		'reserved for a device that has been deleted'
	);
	await page.getByRole('dialog').getByRole('button', { name: 'Remove token' }).click();
	await expect(released).toHaveCount(0);
});

test('the Nomad page lists the clients with their state, Hub drivers and image service', async ({
	page
}) => {
	await signIn(page, ADMIN, '/');
	const environment = page.getByRole('region', { name: 'Environment' });
	const nomad = environment
		.getByRole('listitem')
		.filter({ has: page.getByText('Nomad', { exact: true }) });
	await expect(nomad).toContainText('3 of 3 usable');
	await nomad.getByRole('link', { name: 'View' }).click();
	await expect(page.getByRole('list', { name: 'Status' })).toContainText('3 of 3 usable');
	await page.getByRole('tab', { name: /Clients/ }).click();
	await expect(page).toHaveURL('/environment/nomad?tab=clients');
	const table = page.getByRole('table', { name: 'Clients' });
	await expect(table.getByRole('row')).toHaveCount(4);
	const first = table.locator('tr[data-client="nomad-client-1"]');
	await expect(first).toContainText('Ready');
	await expect(first).toContainText('Eligible');
	await expect(first).toContainText('dc1');
	await page.getByLabel('Client or datacenter').fill('client-2');
	await expect(table.getByRole('row')).toHaveCount(2);
});
