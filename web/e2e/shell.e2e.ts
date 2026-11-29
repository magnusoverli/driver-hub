import { expect, test } from '@playwright/test';
import { ADMIN } from './environment.mjs';
import { signIn } from './support';

test('the theme choice applies at once and is restored before the app starts', async ({ page }) => {
	await signIn(page, ADMIN);
	const root = page.locator('html');
	await page.getByRole('button', { name: 'Theme: Match system' }).click();
	await page.getByRole('menuitemradio', { name: 'Dark' }).click();
	await expect(root).toHaveAttribute('data-theme', 'dark');

	await page.reload({ waitUntil: 'domcontentloaded' });
	expect(await root.getAttribute('data-theme')).toBe('dark');
	await expect(page.getByRole('button', { name: 'Theme: Dark' })).toBeVisible();

	await page.getByRole('button', { name: 'Theme: Dark' }).click();
	await page.getByRole('menuitemradio', { name: 'Match system' }).click();
	await expect(root).not.toHaveAttribute('data-theme');
});

test('the command palette opens from the keyboard and navigates', async ({ page }) => {
	await signIn(page, ADMIN);
	await page.keyboard.press('Control+k');
	const search = page.getByPlaceholder('Type a page or an action');
	await expect(search).toBeFocused();
	await search.fill('releases');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL('/drivers');
	await expect(page.getByRole('dialog')).toBeHidden();

	await page.getByRole('button', { name: /Search or jump to/ }).click();
	await page.getByPlaceholder('Type a page or an action').fill('dark');
	await page.keyboard.press('Enter');
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('every section deep-links, and unknown addresses get a not-found page', async ({ page }) => {
	await signIn(page, ADMIN);
	const sections: [string, string][] = [
		['/', 'Dashboard'],
		['/devices', 'Devices'],
		['/drivers', 'Drivers'],
		['/activity', 'Activity'],
		['/environment/nomad', 'Nomad'],
		['/environment/videoipath', 'VideoIPath'],
		['/settings/users', 'Users'],
		['/settings/api-tokens', 'API tokens'],
		['/settings/advanced', 'Settings']
	];
	for (const [path, heading] of sections) {
		await page.goto(path);
		await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
		await expect(page).toHaveTitle(`${heading} · Driver Hub`);
	}
	// Addresses from earlier versions still lead to the same pages.
	const moved: [string, string][] = [
		['/catalog', '/drivers'],
		['/deployments?show=stopped', '/devices?show=stopped'],
		['/settings/nomad', '/environment/nomad'],
		['/settings/videoipath', '/environment/videoipath'],
		['/settings', '/']
	];
	for (const [from, to] of moved) {
		await page.goto(from);
		await expect(page).toHaveURL(to);
	}
	await page.goto('/no/such/page');
	await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

test('the dashboard shows an unconfigured environment and links to the connection', async ({
	page
}) => {
	await signIn(page, ADMIN);
	await expect(page).toHaveURL('/');
	await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
	const environment = page.getByRole('region', { name: 'Environment' });
	await expect(environment.getByText('Not configured.', { exact: true })).toBeVisible();
	await expect(
		environment.getByText('Starts automatically when you save the Nomad connection.')
	).toBeVisible();
	await environment.getByRole('link', { name: 'View' }).first().click();
	await expect(page).toHaveURL('/environment/nomad');
});

test('on a narrow screen the navigation opens from a menu and closes after choosing', async ({
	page
}) => {
	await signIn(page, ADMIN);
	await page.setViewportSize({ width: 420, height: 860 });
	await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
	await page.getByRole('button', { name: 'Open navigation' }).click();
	const menu = page.getByRole('dialog', { name: 'Navigation' });
	await menu.getByRole('link', { name: 'Drivers' }).click();
	await expect(page).toHaveURL('/drivers');
	await expect(menu).toBeHidden();
	const width = await page.evaluate(() => document.documentElement.scrollWidth);
	expect(width).toBeLessThanOrEqual(420);
});

test('running downloads and builds are counted beside Drivers', async ({ page }) => {
	await page.route('**/api/v1/operations', (route) =>
		route.fulfill({
			json: {
				operations: [
					{
						id: crypto.randomUUID(),
						kind: 'retain',
						state: 'running',
						target: { driverId: 'exampleco-meter', version: '1.5.0' },
						startedAt: new Date().toISOString()
					}
				]
			}
		})
	);
	await signIn(page, ADMIN, '/settings/users');
	await expect(page.getByRole('link', { name: 'Drivers 1 running' })).toBeVisible();
});
