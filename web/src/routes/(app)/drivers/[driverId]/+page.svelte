<script lang="ts">
	import Download from '@lucide/svelte/icons/download';
	import Plus from '@lucide/svelte/icons/plus';
	import SearchX from '@lucide/svelte/icons/search-x';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { getApi } from '#lib/api/context.js';
	import { errorMessage } from '#lib/api/messages.js';
	import { Acquisitions } from '#lib/catalog/acquisitions.svelte.js';
	import AddVersionMenu from '#lib/catalog/AddVersionMenu.svelte';
	import { retainedVersionLabel } from '#lib/catalog/versions.js';
	import {
		catalogDrivers,
		setupPath,
		versionLabel,
		type DriverVersion
	} from '#lib/catalog/drivers.js';
	import DriverOverview from '#lib/catalog/DriverOverview.svelte';
	import {
		catalogKeys,
		publishedQuery,
		retainedQuery,
		type RetainedRelease
	} from '#lib/catalog/queries.js';
	import RemoveReleaseDialog from '#lib/catalog/RemoveReleaseDialog.svelte';
	import DeploymentTable from '#lib/deployments/DeploymentTable.svelte';
	import { freshObservations } from '#lib/deployments/observations.svelte.js';
	import { deploymentsQuery } from '#lib/deployments/queries.js';
	import { sortByName } from '#lib/deployments/view.js';
	import { operationsQuery } from '#lib/operations/operations.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getSession } from '#lib/session/session.svelte.js';
	import { getNotices } from '#lib/shell/notices.js';
	import { capabilitiesQuery } from '#lib/system/queries.js';
	import Badge from '#lib/ui/Badge.svelte';
	import Button from '#lib/ui/Button.svelte';
	import BackLink from '#lib/ui/BackLink.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Card from '#lib/ui/Card.svelte';
	import Checkbox from '#lib/ui/Checkbox.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import IconButton from '#lib/ui/IconButton.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import DetailTabs from '#lib/ui/DetailTabs.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import StatusStrip from '#lib/ui/StatusStrip.svelte';
	import Table from '#lib/ui/Table.svelte';

	const api = getApi();
	const session = getSession();
	const client = useQueryClient();
	// Outcomes of actions that led here, such as removing a version on its own page.
	const notices = getNotices().take('/(app)/drivers/[driverId]');

	const driverId = $derived(page.params.driverId ?? '');
	let prerelease = $state(false);
	let removing = $state<RetainedRelease | null>(null);
	let removeOpen = $state(false);

	const caps = createQuery(() => capabilitiesQuery(api));
	const clusterReady = $derived(caps.data?.nomadConfigured === true);
	const published = createQuery(() => publishedQuery(api, prerelease));
	const retained = createQuery(() => retainedQuery(api));
	const deployments = createQuery(() => ({ ...deploymentsQuery(api), enabled: clusterReady }));
	const operations = createQuery(() => ({
		...operationsQuery(api),
		enabled: caps.data?.asyncAcquisition === true
	}));
	const acquisitions = new Acquisitions({
		api,
		client,
		operations: () => operations.data,
		background: () => caps.data?.asyncAcquisition === true
	});
	const completed = $derived(
		(operations.data ?? [])
			.filter((op) => op.state === 'succeeded')
			.map((op) => op.id)
			.join()
	);
	$effect(() => {
		if (completed) void client.invalidateQueries({ queryKey: catalogKeys.retained() });
	});

	const sorted = $derived(
		sortByName((deployments.data ?? []).filter((device) => device.driverId === driverId))
	);
	const readDevices = freshObservations(() => sorted);
	const devices = $derived(readDevices());
	const driver = $derived(
		catalogDrivers({
			published: (published.data ?? []).filter((release) => release.driverId === driverId),
			retained: (retained.data ?? []).filter((release) => release.driverId === driverId),
			downloading: (operations.data ?? []).flatMap((op) =>
				op.kind === 'retain' && op.state === 'running' && op.target?.driverId && op.target.version
					? [{ driverId: op.target.driverId, version: op.target.version }]
					: []
			),
			devices
		})[0]
	);
	const loaded = $derived(
		retained.data !== undefined && (published.data !== undefined || published.error !== null)
	);

	const releasePage = (version: string) =>
		resolve('/(app)/drivers/[driverId]/[version]', { driverId, version });

	const setUp = (release: RetainedRelease) => setupPath(resolve('/(app)/devices/new'), release);

	function download(version: DriverVersion) {
		void acquisitions.start({ driverId, version: version.version });
	}

	function channel(version: DriverVersion): string {
		if (version.custom) return m.catalog_customer();
		return version.prerelease ? m.catalog_prerelease() : m.catalog_stable();
	}

	function removed() {
		if (removing) {
			acquisitions.tell(
				m.release_removed({
					driver: driverId,
					version: retainedVersionLabel(removing, retained.data ?? [])
				})
			);
		}
		void client.invalidateQueries({ queryKey: catalogKeys.all });
	}
</script>

<BackLink href={resolve('/(app)/drivers')} label={m.nav_drivers()} />

{#each notices as item, index (index)}
	<Callout tone={item.tone} title={item.title} live>{item.body}</Callout>
{/each}

{#if retained.error}
	<PageHeader title={driverId} />
	<Callout tone="fail" title={errorMessage(retained.error)} live />
{:else if !loaded}
	<PageHeader title={driverId} />
	<Card><Loading label={m.catalog_loading()} /></Card>
{:else if !driver}
	<PageHeader title={m.driver_not_found_title()} />
	<Card>
		<EmptyState icon={SearchX} title={m.driver_not_found_title()}>
			<p>{m.driver_not_found_body({ driver: driverId })}</p>
		</EmptyState>
	</Card>
{:else}
	{@const latest = driver.latest}
	{@const ready = driver.newestDownloaded}
	<PageHeader title={driver.name}>
		{#snippet meta()}
			<span class="mono">{driver.driverId}</span>
			{#if ready}
				<Badge tone="ok">{m.catalog_downloaded()}</Badge>
			{:else if latest.state === 'downloading'}
				<Badge tone="progress">{m.catalog_downloading()}</Badge>
			{:else}
				<Badge>{m.catalog_published_only()}</Badge>
			{/if}
			{#if driver.custom}<Badge>{m.catalog_custom()}</Badge>{/if}
		{/snippet}
		{#snippet actions()}
			{#if session.isAdmin}
				{#key driverId}
					<AddVersionMenu
						{driverId}
						{acquisitions}
						buildsEnabled={caps.data?.buildsEnabled === true}
						building={operations.data?.some(
							(op) => op.kind === 'build' && op.state === 'running'
						) === true}
					/>
				{/key}
				{#if latest.state === 'available' && latest.published}
					<Button
						variant={ready ? 'secondary' : 'primary'}
						icon={Download}
						busy={acquisitions.submitting}
						onclick={() => download(latest)}
					>
						{m.driver_download_version({ version: latest.version })}
					</Button>
				{/if}
				{#if ready?.retained && clusterReady}
					<Button variant="primary" icon={Plus} href={setUp(ready.retained)}>
						{ready === latest
							? m.catalog_stage()
							: m.catalog_stage_version({ version: versionLabel(ready, driver.versions) })}
					</Button>
				{/if}
			{/if}
		{/snippet}
	</PageHeader>

	{#if acquisitions.problem}
		<Callout tone="fail" title={acquisitions.problem} live />
	{:else if acquisitions.outcome}
		{@const outcome = acquisitions.outcome}
		<Callout tone={outcome.tone} title={outcome.title} live>
			{#if outcome.body}<p>{outcome.body}</p>{/if}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve()d path plus query -->
			<a href={`${resolve('/(app)/activity')}?tab=downloads`}>{m.catalog_all_activity()}</a>
		</Callout>
	{:else if acquisitions.notice}
		<Callout title={acquisitions.notice} live />
	{/if}
	{#if published.error}
		<Callout tone="warn" title={m.catalog_published_error()} live>
			{errorMessage(published.error)}
		</Callout>
	{/if}

	<DetailTabs
		label={m.driver_tabs_label()}
		tabs={[
			{ value: 'overview', label: m.device_tab_overview(), panel: overviewPanel },
			{
				value: 'versions',
				label: m.driver_versions_title(),
				count: driver.versions.length,
				panel: versionsPanel
			},
			{ value: 'devices', label: m.nav_devices(), count: devices.length, panel: devicesPanel }
		]}
	/>

	{#snippet overviewPanel()}
		<div class="overview">
			<StatusStrip
				cells={[
					{
						id: 'latest',
						label: m.catalog_latest(),
						tone: 'neutral',
						state: versionLabel(latest, driver.versions),
						sub: channel(latest)
					},
					{
						id: 'retained',
						label: m.driver_on_hub(),
						tone: ready ? 'ok' : 'muted',
						state: ready ? versionLabel(ready, driver.versions) : m.driver_on_hub_none(),
						sub: driver.versions.some((version) => version.state === 'downloading')
							? m.catalog_downloading()
							: undefined
					},
					{
						id: 'devices',
						label: m.nav_devices(),
						tone: driver.devices ? 'ok' : 'muted',
						state: String(driver.devices)
					},
					{
						id: 'behind',
						label: m.catalog_behind(),
						tone: driver.behind ? 'warn' : driver.devices ? 'ok' : 'muted',
						state: String(driver.behind)
					}
				]}
			/>
			<DriverOverview
				label={versionLabel(ready ?? latest, driver.versions)}
				release={{ driverId, version: (ready ?? latest).version }}
				downloaded={ready !== undefined}
			/>
		</div>
	{/snippet}

	{#snippet versionsPanel()}
		<div class="panel-bar">
			<Checkbox bind:checked={prerelease}>{m.catalog_include_pre()}</Checkbox>
		</div>
		<Table label={m.driver_versions_title()}>
			<thead>
				<tr>
					<th scope="col">{m.catalog_version()}</th>
					<th scope="col">{m.catalog_channel()}</th>
					<th scope="col">{m.catalog_availability()}</th>
					<th scope="col" class="numeric">{m.catalog_devices()}</th>
					{#if session.isAdmin}
						<th scope="col"><span class="visually-hidden">{m.users_column_actions()}</span></th>
					{/if}
				</tr>
			</thead>
			<tbody>
				{#each driver.versions as version (version.version)}
					<tr data-row-link>
						<td>
							<a class="row-link version-link mono" href={releasePage(version.version)}>
								{versionLabel(version, driver.versions)}
							</a>
						</td>
						<td>{channel(version)}</td>
						<td>
							{#if version.state === 'downloaded'}
								<Badge tone="ok">{m.catalog_downloaded()}</Badge>
							{:else if version.state === 'downloading'}
								<Badge tone="progress">{m.catalog_downloading()}</Badge>
							{:else}
								<Badge>{m.catalog_published_only()}</Badge>
							{/if}
						</td>
						<td class="numeric">
							{#if version.devices}<span class="mono">{version.devices}</span>
							{:else}<span class="none">—</span>{/if}
						</td>
						{#if session.isAdmin}
							<td class="above">
								<span class="row-actions">
									{#if version.retained}
										{@const release = version.retained}
										{#if clusterReady}
											<Button size="sm" href={setUp(release)}>{m.catalog_stage()}</Button>
										{/if}
										<IconButton
											size="sm"
											icon={Trash2}
											label={m.release_remove_label({
												name: release.displayName,
												version: versionLabel(version, driver.versions)
											})}
											onclick={() => {
												removing = release;
												removeOpen = true;
											}}
										/>
									{:else if version.state === 'available' && version.published}
										<Button
											size="sm"
											disabled={acquisitions.submitting}
											onclick={() => download(version)}
										>
											{m.catalog_download()}
										</Button>
									{/if}
								</span>
							</td>
						{/if}
					</tr>
				{/each}
			</tbody>
		</Table>
	{/snippet}

	{#snippet devicesPanel()}
		{#if !clusterReady}
			<p class="panel">{m.driver_devices_no_cluster()}</p>
		{:else if deployments.error}
			<p class="panel">{errorMessage(deployments.error)}</p>
		{:else if !deployments.data}
			<Loading label={m.devices_loading()} />
		{:else if devices.length}
			<DeploymentTable
				releases={retained.data ?? []}
				rows={devices}
				updates={new Map()}
				showInventory={devices.some(
					(device) => device.approvalEvidence?.reason !== 'reader_not_configured'
				)}
			/>
		{:else}
			<p class="panel">{m.driver_no_devices()}</p>
		{/if}
	{/snippet}
{/if}

{#if removing && session.isAdmin}
	<RemoveReleaseDialog bind:open={removeOpen} release={removing} onRemoved={removed} />
{/if}

<style>
	.overview {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		padding-bottom: var(--space-5);
	}

	.overview > :global(.strip) {
		border-bottom: 1px solid var(--border);
	}

	.panel-bar {
		display: flex;
		justify-content: flex-end;
		padding: var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--border);
	}

	.version-link {
		color: var(--text);
		font-weight: var(--weight-semibold);
		text-decoration: none;
	}

	.version-link:hover {
		text-decoration: underline;
	}

	.none {
		color: var(--text-3);
	}

	.numeric {
		font-variant-numeric: tabular-nums;
		text-align: right;
	}

	/* Controls in a row stay clickable above the link that covers the row. */
	.above {
		position: relative;
		z-index: 1;
	}

	.row-actions {
		display: flex;
		justify-content: flex-end;
		align-items: center;
		gap: var(--space-2);
	}

	.panel {
		padding: var(--space-4);
		color: var(--text-2);
	}
</style>
