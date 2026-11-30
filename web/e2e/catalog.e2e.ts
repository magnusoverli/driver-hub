import { expect, test, type Page } from '@playwright/test';
import type { ResponseBody } from '#lib/api/types.js';
import { ADMIN, SERVICE_TOKEN } from './environment.mjs';
import { createAccount, signIn } from './support';
import { ociArchive } from './cluster/seed.mjs';

const release = { driverId: 'exampleco-meter', version: '1.4.0' };

/** Opens a catalog row's action menu and returns the menu. */
async function rowMenu(page: Page, name: string) {
	await page.getByRole('button', { name: `Actions for ${name}` }).click();
	return page.getByRole('menu');
}

async function openCustomDriver(page: Page, action: 'Import local image' | 'Build from source…') {
	await page.getByRole('button', { name: 'Add custom driver' }).click();
	await page.getByRole('menuitem', { name: action }).click();
}

test('published prereleases can be downloaded and only become local after completion', async ({
	page
}) => {
	// Chromium exposes getRandomValues but not randomUUID on plain HTTP LAN origins.
	await page.addInitScript(() => Object.defineProperty(crypto, 'randomUUID', { value: undefined }));
	const keys: string[] = [];
	let state: 'idle' | 'running' | 'succeeded' = 'idle';
	const op = {
		id: crypto.randomUUID(),
		kind: 'retain',
		target: release,
		startedAt: new Date().toISOString()
	};
	await page.route('**/api/v1/releases?*', (route) =>
		route.fulfill({
			json: {
				releases:
					new URL(route.request().url()).searchParams.get('prerelease') === 'true'
						? [{ ...release, prerelease: true }]
						: []
			}
		})
	);
	await page.route('**/api/v1/retained', (route) =>
		route.fulfill({
			json: {
				releases:
					state === 'succeeded'
						? [
								{
									...release,
									displayName: 'Example Meter',
									origin: 'maintainer',
									digest: 'sha256:abc'
								}
							]
						: []
			}
		})
	);
	await page.route('**/api/v1/operations', (route) =>
		route.fulfill({ json: { operations: state === 'idle' ? [] : [{ ...op, state }] } })
	);
	await page.route('**/api/v1/retained/exampleco-meter/1.4.0', async (route) => {
		expect(route.request().method()).toBe('PUT');
		expect(route.request().headers()['prefer']).toBe('respond-async');
		const key = route.request().headers()['idempotency-key'];
		expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		keys.push(key);
		if (keys.length === 1) return route.abort('connectionreset');
		state = 'running';
		await route.fulfill({ status: 202, json: { ...op, state } });
	});
	await signIn(page, ADMIN, '/drivers');
	await expect(page.getByText(/No matching releases have been published/)).toBeVisible();
	await page.getByLabel('Include prereleases').check();
	const download = 'Download 1.4.0';
	await (await rowMenu(page, release.driverId)).getByRole('menuitem', { name: download }).click();
	await expect(page.locator('[data-sonner-toast][aria-live="assertive"]')).toBeVisible();
	expect(keys).toHaveLength(1);
	await (await rowMenu(page, release.driverId)).getByRole('menuitem', { name: download }).click();
	const row = page
		.getByRole('table', { name: 'Drivers' })
		.getByRole('row')
		.filter({ hasText: release.driverId });
	await expect(row).toContainText('Downloading…');
	await expect(page.getByText('Downloading exampleco-meter 1.4.0…')).toBeVisible();
	// While it downloads there is nothing to do with it, so its row has no action menu.
	await expect(page.getByRole('button', { name: `Actions for ${release.driverId}` })).toHaveCount(
		0
	);
	expect(keys).toEqual([keys[0], keys[0]]);
	state = 'succeeded';
	await expect(page.getByText('exampleco-meter 1.4.0 is downloaded.')).toBeVisible();
	await expect(row).toContainText('Downloaded');
	await page.getByRole('radio', { name: /On this Hub/ }).check();
	await expect(row.getByRole('link', { name: 'Example Meter' })).toBeVisible();
});

test('a viewer can browse releases but cannot download or build them', async ({
	page,
	request
}) => {
	await page.route('**/api/v1/releases?*', (route) =>
		route.fulfill({ json: { releases: [{ ...release, prerelease: false }] } })
	);
	await signIn(page, await createAccount(request, 'viewer'), '/drivers');
	await expect(page.getByRole('link', { name: release.driverId })).toBeVisible();
	// Viewers get no actions, so rows have no action menu.
	await expect(page.getByRole('button', { name: /^Actions for/ })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add custom driver' })).toHaveCount(0);
	await page.getByRole('link', { name: release.driverId }).click();
	await expect(page.getByRole('button', { name: /^Download/ })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add version' })).toHaveCount(0);
});

test('a driver page imports and builds new versions with its driver ID locked', async ({
	page
}) => {
	const driverId = 'versioned-probe';
	await page.route('**/api/v1/releases?*', (route) =>
		route.fulfill({
			json: { releases: [{ driverId, version: '1.0.0', prerelease: false }] }
		})
	);
	await signIn(page, ADMIN, `/drivers/${driverId}`);
	const menu = page.getByRole('button', { name: 'Add version' });
	const dialog = page.getByRole('dialog');
	const id = dialog.getByLabel('Driver ID', { exact: true });
	await menu.click();
	await expect(page.getByRole('menuitem', { name: /Build from source/ })).toBeDisabled();
	await page.getByRole('menuitem', { name: 'Import local image' }).click();
	await expect(id).toHaveValue(driverId);
	await expect(id).not.toBeEditable();
	await dialog.getByLabel('Version', { exact: true }).fill('1.1.0');
	await dialog.getByLabel('Image archive', { exact: true }).setInputFiles({
		name: 'probe.tar.gz',
		mimeType: 'application/gzip',
		buffer: ociArchive(driverId).bytes
	});
	await dialog.getByRole('button', { name: 'Import image', exact: true }).click();
	await expect(dialog).toBeHidden();
	await page.getByRole('tab', { name: /Versions/ }).click();
	await expect(page.getByRole('link', { name: '1.1.0', exact: true })).toHaveAttribute(
		'href',
		`/drivers/${driverId}/1.1.0`
	);

	await page.route('**/api/v1/capabilities', async (route) => {
		const response = await route.fetch();
		const capabilities = (await response.json()) as ResponseBody<'/capabilities', 'get'>;
		await route.fulfill({
			json: { ...capabilities, buildsEnabled: true, asyncAcquisition: false }
		});
	});
	await page.route('**/api/v1/builds', async (route) => {
		await route.fulfill({
			json: { record: { driverId, version: '0.0.0-local.36f3c48c', softwareVersion: '0.0.4' } }
		});
	});
	await page.reload();
	await menu.click();
	await page.getByRole('menuitem', { name: /Build from source/ }).click();
	await expect(id).toHaveValue(driverId);
	await expect(id).not.toBeEditable();
	await dialog.getByLabel('Driver source ZIP').setInputFiles({
		name: 'probe.zip',
		mimeType: 'application/zip',
		buffer: Buffer.from('mock archive')
	});
	const submitted = page.waitForRequest('**/api/v1/builds');
	await dialog.getByRole('button', { name: 'Build driver' }).click();
	expect((await submitted).postDataJSON()).toMatchObject({ driverId });
	await expect(
		page.getByText(`${driverId} 0.0.4 (build 36f3c48c) is built and ready to set up.`)
	).toBeVisible();
});

test('an admin imports a local OCI archive without a cluster and sees the verified release', async ({
	page
}) => {
	await page.route('**/api/v1/releases?*', (route) => route.fulfill({ json: { releases: [] } }));
	await signIn(page, ADMIN, '/drivers');
	const driverId = 'uploaded-meter';
	const version = '1.2.0+local';
	const file = ociArchive(driverId);
	const configuration = JSON.stringify({
		schemaVersion: 1,
		controlHealth: { port: 8080, path: '/control' },
		inputs: []
	});
	const dialog = page.getByRole('dialog');
	async function fill(name: string) {
		await openCustomDriver(page, 'Import local image');
		await dialog.getByLabel('Driver ID', { exact: true }).fill(driverId);
		await dialog.getByLabel('Version', { exact: true }).fill(version);
		await dialog.getByText('Optional details', { exact: true }).click();
		await dialog.getByLabel('Display name', { exact: true }).fill(name);
		await dialog.getByLabel('Source commit', { exact: true }).fill('c'.repeat(40));
		await dialog.getByLabel('Source directory', { exact: true }).fill('Drivers/Meter');
		await dialog.getByLabel('Image archive', { exact: true }).setInputFiles({
			name: 'meter.oci.tar.gz',
			mimeType: 'application/gzip',
			buffer: file.bytes
		});
		await dialog
			.getByLabel('Configuration declaration (JSON)', { exact: true })
			.fill(configuration);
	}
	await fill('Uploaded meter');
	const submit = dialog.getByRole('button', { name: 'Import image', exact: true });
	await dialog.getByLabel('Configuration declaration (JSON)', { exact: true }).fill('not-json');
	await submit.click();
	await expect(dialog.getByText(/Enter a JSON object/)).toBeVisible();
	await dialog.getByLabel('Configuration declaration (JSON)', { exact: true }).fill(configuration);
	await submit.click();
	await page.getByRole('link', { name: 'Uploaded meter' }).click();
	await page.getByRole('tab', { name: /Versions/ }).click();
	await page.getByRole('link', { name: version, exact: true }).click();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Uploaded meter ${version}`);
	await expect(page.getByTitle(file.digest)).toBeVisible();
	await expect(page.getByText('/control · 8080')).toBeVisible();
	await page.goto('/drivers');

	await fill('Different content');
	await submit.click();
	await expect(dialog.getByRole('alert')).toContainText('Use a new version');
	await dialog.getByLabel('Display name', { exact: true }).fill('Uploaded meter');
	await submit.click();
	await expect(dialog).toBeHidden();
	await expect(
		page.getByText(`${driverId} ${version} is imported and ready to set up.`)
	).toBeVisible();
});

test('the three required fields import a deployable release with no source metadata', async ({
	page
}) => {
	await page.route('**/api/v1/releases?*', (route) => route.fulfill({ json: { releases: [] } }));
	await signIn(page, ADMIN, '/drivers');
	await openCustomDriver(page, 'Import local image');
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByLabel('Source commit', { exact: true })).toBeHidden();
	const help = dialog.getByRole('button', { name: 'Help: Driver ID' });
	await help.focus();
	await expect(page.getByRole('tooltip')).toContainText('Stable driver ID');
	await help.press('Escape');
	await expect(dialog).toBeVisible();
	const driverId = 'minimal-import-meter';
	await dialog.getByLabel('Driver ID', { exact: true }).fill(driverId);
	await dialog.getByLabel('Version', { exact: true }).fill('1.0.0');
	await dialog.getByLabel('Image archive', { exact: true }).setInputFiles({
		name: 'meter.oci.tar.gz',
		mimeType: 'application/gzip',
		buffer: ociArchive(driverId).bytes
	});
	await dialog.getByRole('button', { name: 'Import image', exact: true }).click();
	await page.getByRole('link', { name: driverId, exact: true }).click();
	await page.getByRole('tab', { name: /Versions/ }).click();
	await page.getByRole('link', { name: '1.0.0', exact: true }).click();
	await expect(page.getByText('Source commit', { exact: true })).toHaveCount(0);
	await expect(page.getByText('Hub can only see whether it runs')).toBeVisible();
	await page.getByRole('tab', { name: /Inputs/ }).click();
	await expect(page.getByText('This driver declares no configuration inputs')).toBeVisible();
});

test('source build progress and failure are shown without leaving Drivers', async ({ page }) => {
	await page.route('**/api/v1/capabilities', async (route) => {
		const response = await route.fetch();
		const capabilities = (await response.json()) as Record<string, unknown>;
		await route.fulfill({ json: { ...capabilities, buildsEnabled: true } });
	});
	await page.route('**/api/v1/releases?*', (route) => route.fulfill({ json: { releases: [] } }));
	const zip = Buffer.from('mock source archive');
	const body = {
		driverId: 'exampleco-meter',
		sourceZip: zip.toString('base64'),
		platform: 'linux/arm64'
	};
	const op = {
		id: crypto.randomUUID(),
		kind: 'build',
		target: { driverId: body.driverId },
		startedAt: new Date().toISOString()
	};
	let submitted = false;
	let failed = false;
	await page.route('**/api/v1/builds', async (route) => {
		expect(route.request().postDataJSON()).toEqual(body);
		submitted = true;
		await route.fulfill({ status: 202, json: { ...op, state: 'running' } });
	});
	await page.route('**/api/v1/operations', (route) =>
		route.fulfill({
			json: {
				operations: submitted
					? [
							failed
								? {
										...op,
										state: 'failed',
										failure: { error: 'Buildx failed', code: 'build_failed', status: 422 }
									}
								: { ...op, state: 'running', buildPhase: 'building' }
						]
					: []
			}
		})
	);
	await signIn(page, ADMIN, '/drivers');
	await openCustomDriver(page, 'Build from source…');
	await page.getByLabel('Driver ID').fill(body.driverId);
	await page
		.getByLabel('Driver source ZIP')
		.setInputFiles({ name: 'driver.zip', mimeType: 'application/zip', buffer: zip });
	await page.getByLabel('Platform').selectOption(body.platform);
	await page.getByRole('button', { name: 'Build driver' }).click();
	await expect(
		page.getByRole('region', { name: /Notifications/ }).getByText('Building the driver image')
	).toBeVisible();
	failed = true;
	const result = page
		.locator('[data-sonner-toast][aria-live="assertive"]')
		.filter({ hasText: 'Building exampleco-meter failed' });
	await expect(result).toContainText('Buildx failed');
	await expect(result.getByRole('button', { name: 'All activity', exact: false })).toBeVisible();
	await expect(page).toHaveURL('/drivers');
});

test('a removed customer release leaves the catalog, after typing its version', async ({
	page,
	request
}) => {
	await page.route('**/api/v1/releases?*', (route) => route.fulfill({ json: { releases: [] } }));
	const driverId = 'removable-meter';
	const imported = await request.put(`/api/v1/imports/${driverId}/3.0.0`, {
		headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
		multipart: {
			image: {
				name: 'image.oci.tar.gz',
				mimeType: 'application/gzip',
				buffer: ociArchive(driverId).bytes
			}
		}
	});
	expect(imported.status(), await imported.text()).toBe(201);
	await signIn(page, ADMIN, `/drivers/${driverId}/3.0.0`);
	await page.getByRole('button', { name: 'Remove…' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText('Removing it is final');
	await dialog.getByLabel('Type 3.0.0 to confirm').fill('3.0.0');
	await dialog.getByRole('button', { name: 'Remove release' }).click();
	await expect(page).toHaveURL(`/drivers/${driverId}`);
	const toast = page
		.getByRole('region', { name: /Notifications/ })
		.getByRole('listitem')
		.filter({ hasText: `${driverId} 3.0.0 was removed from this Hub` });
	await expect(toast).toBeInViewport();
	await expect(toast.getByRole('button', { name: 'Dismiss notification' })).toBeVisible();
	await toast.hover();
	await page.clock.install();
	await page.clock.runFor(5500);
	await expect(toast).toBeVisible();
	await page.mouse.move(0, 0);
	await page.clock.runFor(5500);
	await expect(toast).toHaveCount(0);
	await page.goto('/drivers');
	await expect(page.getByRole('link', { name: driverId })).toHaveCount(0);
});

test('the import form explains missing and malformed fields before uploading', async ({ page }) => {
	await page.route('**/api/v1/releases?*', (route) => route.fulfill({ json: { releases: [] } }));
	let uploads = 0;
	await page.route('**/api/v1/imports/**', (route) => {
		uploads++;
		return route.abort();
	});
	await signIn(page, ADMIN, '/drivers');
	await openCustomDriver(page, 'Import local image');
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('button', { name: 'Import image', exact: true }).click();
	await expect(dialog.getByLabel('Driver ID', { exact: true })).toHaveAccessibleDescription(
		/Enter the driver ID\./
	);
	await expect(dialog.getByLabel('Image archive', { exact: true })).toHaveAccessibleDescription(
		/no larger than 2 GiB/
	);
	await dialog.getByLabel('Driver ID', { exact: true }).fill('Not_Valid');
	await dialog.getByLabel('Version', { exact: true }).fill('1.0');
	await expect(dialog.getByText('Use lowercase letters and digits')).toBeVisible();
	await expect(dialog.getByText('Use a SemVer version such as 1.2.0.')).toBeVisible();
	expect(uploads).toBe(0);
});
