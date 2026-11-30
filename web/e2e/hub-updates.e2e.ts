import { expect, test } from '@playwright/test';
import { ADMIN } from './environment.mjs';
import { signIn } from './support';

test('target notes render in Hub; ignore is reversible from About; start requires confirmation', async ({
	page
}) => {
	const version = 'v0.0.19',
		installed = 'v0.0.18';
	let ignored = '',
		phase = '',
		enabled = false,
		starts = 0;
	await page.route('**/api/v1/hub-updates**', async (route) => {
		const req = route.request(),
			path = new URL(req.url()).pathname;
		if (req.method() === 'POST' && path.endsWith('/enable')) enabled = true;
		if (req.method() === 'POST' && /\/(start|ignore)$/.test(path)) {
			expect(req.postDataJSON()).toEqual({ version });
			if (path.endsWith('/ignore')) ignored = version;
			else {
				starts++;
				phase = 'downloading';
			}
			return route.fulfill({ json: { accepted: true } });
		}
		return route.fulfill({
			json: {
				installed,
				managed: enabled,
				updater: enabled ? 'enabled' : 'available',
				ignored,
				checked: 1,
				checkError: false,
				operation: phase ? { phase, version } : null,
				candidate: {
					version,
					readiness: 'ready',
					notes: '## Changes\n\n- Keep **existing mounts**.\n- Render `<script>` as text.'
				}
			}
		});
	});
	await signIn(page, ADMIN, '/');
	await expect(page.getByRole('button', { name: 'Update', exact: true })).toBeHidden();
	await page
		.getByRole('region', { name: /Notifications/ })
		.getByRole('button', { name: 'About' })
		.click();
	await expect(page).toHaveURL('/about');
	await page.getByRole('button', { name: 'Enable one-click updates' }).click();
	await expect(page.getByRole('button', { name: 'Update', exact: true })).toBeEnabled();
	expect(starts).toBe(0);
	await page.getByText('What’s new in v0.0.19').click();
	await expect(page.getByRole('heading', { name: 'Changes', exact: true })).toBeVisible();
	await expect(page.getByText('existing mounts', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Ignore this version' }).click();
	await page.goto('/');
	await expect(
		page.getByRole('region', { name: /Notifications/ }).getByText('Driver Hub v0.0.19 is available')
	).toBeHidden();
	await page.goto('/about');
	await page.getByRole('button', { name: 'Update', exact: true }).click();
	expect(starts).toBe(0);
	await page.getByRole('dialog').getByRole('button', { name: 'Update', exact: true }).click();
	await expect(page.getByText('Downloading update · v0.0.19')).toBeVisible();
	expect(starts).toBe(1);
});

test('About can check eligibility before a release exists and explains a blocked setup', async ({
	page
}) => {
	await page.route('**/api/v1/hub-updates**', (route) => {
		if (route.request().url().endsWith('/enable'))
			return route.fulfill({
				status: 409,
				json: { error: 'Missing rollback image', code: 'conflict' }
			});
		return route.fulfill({
			json: {
				installed: 'v0.0.20',
				updater: 'available',
				managed: false,
				checked: 1,
				checkError: false,
				ignored: '',
				operation: null,
				candidate: null
			}
		});
	});
	await signIn(page, ADMIN, '/about');
	await page.getByRole('button', { name: 'Enable one-click updates' }).click();
	await expect(page.getByText('Missing rollback image')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Update', exact: true })).toBeHidden();
});

test('a completed update leaves About showing the installed build and update controls', async ({
	page
}) => {
	await page.route('**/api/v1/hub-updates**', (route) =>
		route.fulfill({
			json: {
				installed: 'v0.0.22',
				updater: 'enabled',
				managed: true,
				checked: 1,
				checkError: false,
				ignored: '',
				operation: { phase: 'succeeded', version: 'v0.0.22' },
				candidate: null
			}
		})
	);
	// As if this tab had started the update before the manager restarted.
	await page.addInitScript(() => sessionStorage.setItem(`hub-update:${'admin'}`, 'v0.0.22'));
	await signIn(page, ADMIN, '/');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await expect(page.getByText('Update verified · v0.0.22')).toBeHidden();
	await page.goto('/about');
	await expect(page.getByRole('heading', { name: 'Installed build' })).toBeVisible();
	await expect(page.getByText('No newer stable release.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Check now' })).toBeEnabled();
	await expect(page.getByText('Update verified · v0.0.22')).toBeHidden();
	await expect(page.getByRole('button', { name: 'Load updated interface' })).toBeHidden();
	await page.goto('/');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await expect(page.getByText('Update verified · v0.0.22')).toBeHidden();
});
