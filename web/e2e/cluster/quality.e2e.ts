import { accessibilityViolations as audit } from '../accessibility';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from '../environment.mjs';
import { signIn } from '../support';
import { DEVICES, stubUpdates } from './fixture';

// Where scrollbars take up space (Linux and Windows by default), an area that overflows by a pixel
// or two shows a scrollbar with nothing to scroll. Page-level scrolling is left out. On narrow
// screens, tables and tab bars may scroll sideways by any amount, so only `sideways` checks that.
function strayScrolling(page: Page, sideways: boolean) {
	return page.evaluate((sideways) => {
		const scrolls = (value: string) => value === 'auto' || value === 'scroll';
		const stray = (pixels: number) => pixels > 0 && pixels <= 4;
		return [...document.querySelectorAll('body *')].flatMap((element) => {
			const style = getComputedStyle(element);
			const across = scrolls(style.overflowX) ? element.scrollWidth - element.clientWidth : 0;
			const down = scrolls(style.overflowY) ? element.scrollHeight - element.clientHeight : 0;
			if (!stray(down) && !(sideways && stray(across))) return [];
			return [`${element.getAttribute('class') ?? element.tagName} overflows ${across}×${down}px`];
		});
	}, sideways);
}

test('no tab bar, table or panel scrolls by a stray pixel', async ({ page }) => {
	await stubUpdates(page);
	await page.route('**/api/v1/releases?*', (route) =>
		route.fulfill({
			json: { releases: [{ driverId: 'exampleco-meter', version: '1.5.0', prerelease: false }] }
		})
	);
	await signIn(page, ADMIN, '/');
	for (const width of [1440, 420]) {
		await page.setViewportSize({ width, height: 900 });
		for (const path of [
			'/',
			'/devices',
			`/devices/${DEVICES.studio.nodeId}`,
			'/devices/new',
			'/drivers',
			'/drivers/exampleco-meter',
			'/drivers/exampleco-meter/1.4.0',
			'/activity',
			'/settings/users',
			'/environment/nomad',
			'/environment/videoipath',
			'/settings/api-tokens',
			'/settings/advanced'
		]) {
			await page.goto(path);
			await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
			await expect(page.getByRole('status').filter({ hasText: /Loading/ })).toHaveCount(0);
			expect(await strayScrolling(page, width > 1000), `${path} at ${width}px`).toEqual([]);
		}
	}
});

for (const colorScheme of ['light', 'dark'] as const) {
	test.describe(`${colorScheme} theme`, () => {
		test.use({ colorScheme });

		test('dashboard, drivers, staging, activity and site pages meet WCAG 2.2 AA', async ({
			page
		}) => {
			await stubUpdates(page);
			await page.route('**/api/v1/releases?*', (route) =>
				route.fulfill({
					json: { releases: [{ driverId: 'exampleco-meter', version: '1.5.0', prerelease: false }] }
				})
			);
			await signIn(page, ADMIN, '/drivers');
			await expect(page.getByRole('table', { name: 'Drivers' })).toBeVisible();
			expect(await audit(page)).toEqual([]);

			await page.getByRole('button', { name: 'Actions for ExampleCo Meter' }).click();
			await page.getByRole('menuitem', { name: /^New device with/ }).click();
			const stage = page.getByRole('main');
			await stage.getByLabel('Device name').fill('Accessibility meter');
			await stage.getByRole('button', { name: 'Create and start' }).click();
			await expect(stage.getByText('Required.').first()).toBeVisible();
			expect(await audit(page)).toEqual([]);

			for (const [path, heading] of [
				['/', 'Dashboard'],
				['/devices', 'Devices'],
				[`/devices/${DEVICES.studio.nodeId}`, 'Studio 3 meter'],
				['/drivers/exampleco-meter/1.4.0', 'ExampleCo Meter'],
				['/activity', 'Activity'],
				['/settings/users', 'Users'],
				['/environment/nomad', 'Nomad'],
				['/environment/videoipath', 'VideoIPath'],
				['/settings/api-tokens', 'API tokens'],
				['/settings/advanced', 'Settings']
			]) {
				await page.goto(path);
				await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
				await expect(page.getByRole('status').filter({ hasText: /Loading/ })).toHaveCount(0);
				expect(await audit(page), path).toEqual([]);
			}

			await page.goto('/settings/users');
			await page.getByRole('button', { name: 'Add account' }).click();
			await expect(page.getByRole('dialog')).toBeVisible();
			expect(await audit(page)).toEqual([]);

			await page.goto(`/devices/${DEVICES.spare.nodeId}`);
			await page.getByRole('button', { name: 'More actions' }).click();
			await page.getByRole('menuitem', { name: 'Delete device…' }).click();
			await expect(page.getByRole('dialog')).toBeVisible();
			expect(await audit(page)).toEqual([]);
			await page.keyboard.press('Escape');

			await page.setViewportSize({ width: 420, height: 860 });
			await page.getByRole('button', { name: 'Open navigation' }).click();
			await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
			expect(await audit(page)).toEqual([]);
		});
	});
}
