<script lang="ts">
	import Download from '@lucide/svelte/icons/download';
	import Plus from '@lucide/svelte/icons/plus';
	import SearchX from '@lucide/svelte/icons/search-x';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { getApi } from '#lib/api/context.js';
	import { isApiError } from '#lib/api/errors.js';
	import { errorMessage } from '#lib/api/messages.js';
	import { acquire } from '#lib/catalog/acquire.js';
	import { releaseVersionLabel } from '#lib/catalog/versions.js';
	import { catalogKeys, releaseQuery } from '#lib/catalog/queries.js';
	import ReleaseInputs from '#lib/catalog/ReleaseInputs.svelte';
	import RemoveReleaseDialog from '#lib/catalog/RemoveReleaseDialog.svelte';
	import { setupPath } from '#lib/catalog/drivers.js';
	import { deploymentsQuery } from '#lib/deployments/queries.js';
	import { freshObservations } from '#lib/deployments/observations.svelte.js';
	import DeploymentTable from '#lib/deployments/DeploymentTable.svelte';
	import { shortDigest } from '#lib/deployments/view.js';
	import { operationKeys } from '#lib/operations/operations.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getSession } from '#lib/session/session.svelte.js';
	import { getNotices } from '#lib/shell/notices.js';
	import { capabilitiesQuery } from '#lib/system/queries.js';
	import Badge from '#lib/ui/Badge.svelte';
	import Button from '#lib/ui/Button.svelte';
	import BackLink from '#lib/ui/BackLink.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Card from '#lib/ui/Card.svelte';
	import CopyButton from '#lib/ui/CopyButton.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import DetailSection from '#lib/ui/DetailSection.svelte';
	import DetailTabs from '#lib/ui/DetailTabs.svelte';
	import Facts from '#lib/ui/Facts.svelte';
	import HelpTip from '#lib/ui/HelpTip.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';

	const api = getApi();
	const session = getSession();
	const queryClient = useQueryClient();
	const notices = getNotices();

	const identity = $derived({
		driverId: page.params.driverId ?? '',
		version: page.params.version ?? ''
	});
	const capabilities = createQuery(() => capabilitiesQuery(api));
	// The copy on this Hub is authoritative; otherwise show what is published upstream.
	const retained = createQuery(() => ({
		...releaseQuery(api, 'retained', identity),
		retry: false
	}));
	const notRetained = $derived(isApiError(retained.error) && retained.error.status === 404);
	const published = createQuery(() => ({
		...releaseQuery(api, 'published', identity),
		enabled: notRetained
	}));
	const release = $derived(retained.data ?? published.data);
	const record = $derived(release?.record);
	const label = $derived(releaseVersionLabel(record ?? identity));
	const declaration = $derived(release?.configuration);
	const clusterReady = $derived(capabilities.data?.nomadConfigured === true);
	const deployments = createQuery(() => ({
		...deploymentsQuery(api),
		enabled: retained.data !== undefined
	}));
	const readRunning = freshObservations(() =>
		(deployments.data ?? []).filter(
			(d) => d.driverId === identity.driverId && d.version === identity.version
		)
	);
	const running = $derived(readRunning());
	const notFound = $derived(
		notRetained && isApiError(published.error) && published.error.status === 404
	);
	const loadError = $derived(
		(!notRetained && retained.error) || (notRetained && !notFound && published.error) || null
	);

	let removeOpen = $state(false);
	let downloading = $state(false);
	let notice = $state<string | null>(null);
	let problem = $state<string | null>(null);

	async function download() {
		downloading = true;
		problem = notice = null;
		try {
			const result = await acquire(api, identity, capabilities.data?.asyncAcquisition === true);
			if (result.kind === 'operation') {
				notice = m.release_download_started();
				void queryClient.invalidateQueries({ queryKey: operationKeys.all });
			} else {
				void queryClient.invalidateQueries({ queryKey: catalogKeys.all });
			}
		} catch (error) {
			problem = errorMessage(error);
		} finally {
			downloading = false;
		}
	}

	async function removed() {
		notices.leave('/(app)/drivers/[driverId]', {
			tone: 'info',
			title: m.release_removed({ driver: identity.driverId, version: label })
		});
		queryClient.removeQueries({ queryKey: catalogKeys.all });
		await goto(resolve('/(app)/drivers/[driverId]', { driverId: identity.driverId }));
	}

	const github = 'https://github.com/VideoIPath/VideoIPath_External_Drivers/tree';
</script>

<BackLink
	href={resolve('/(app)/drivers/[driverId]', { driverId: identity.driverId })}
	label={record?.displayName ?? identity.driverId}
/>

{#if notFound}
	<PageHeader title={m.release_not_found_title()} />
	<Card>
		<EmptyState icon={SearchX} title={m.release_not_found_title()}>
			<p>{m.release_not_found_body(identity)}</p>
		</EmptyState>
	</Card>
{:else if loadError}
	<PageHeader title={m.release_title()} />
	<Callout tone="fail" title={m.release_error_title()} live>{errorMessage(loadError)}</Callout>
{:else if !release || !record || !declaration}
	<PageHeader title={m.release_title()} />
	<Card><Loading label={m.catalog_loading()} /></Card>
{:else}
	<PageHeader title={`${record.displayName} ${label}`}>
		{#snippet meta()}
			<span class="mono">{record.driverId}</span>
			{#if retained.data}
				<Badge tone="ok">{m.catalog_downloaded()}</Badge>
			{:else}
				<Badge>{m.catalog_published_only()}</Badge>
			{/if}
			<Badge tone={record.origin === 'customer' ? 'neutral' : 'accent'}>
				{record.origin === 'customer' ? m.catalog_customer() : m.catalog_maintainer()}
			</Badge>
		{/snippet}
		{#snippet actions()}
			{#if session.isAdmin}
				{#if retained.data}
					{#if clusterReady}
						<Button
							variant="primary"
							icon={Plus}
							href={setupPath(resolve('/(app)/devices/new'), identity)}
						>
							{m.catalog_stage()}
						</Button>
					{/if}
					<Button icon={Trash2} onclick={() => (removeOpen = true)}>
						{m.release_remove_action()}
					</Button>
				{:else}
					<Button variant="primary" icon={Download} busy={downloading} onclick={download}>
						{m.catalog_download()}
					</Button>
				{/if}
			{/if}
		{/snippet}
	</PageHeader>

	{#if notice}
		<Callout title={notice} live>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve()d path plus query -->
			<a href={`${resolve('/(app)/activity')}?tab=downloads`}>{m.catalog_all_activity()}</a>
		</Callout>
	{/if}
	{#if problem}<Callout tone="fail" title={problem} live />{/if}

	<DetailTabs
		label={m.release_tabs_label()}
		tabs={[
			{ value: 'overview', label: m.device_tab_overview(), panel: overviewPanel },
			{
				value: 'inputs',
				label: m.release_inputs_title(),
				count: declaration.inputs.length,
				panel: inputsPanel
			},
			...(retained.data
				? [
						{
							value: 'devices',
							label: m.nav_devices(),
							count: running.length,
							panel: devicesPanel
						}
					]
				: [])
		]}
	/>

	{#snippet overviewPanel()}
		<div class="overview">
			<DetailSection title={m.release_facts_title()}>
				<Facts>
					<dt>{m.facts_driver()}</dt>
					<dd>
						<a href={resolve('/(app)/drivers/[driverId]', { driverId: record.driverId })}>
							<code>{record.driverId}</code>
						</a>
					</dd>
					<dt>{m.facts_version()}</dt>
					<dd><span class="mono" title={record.version}>{label}</span></dd>
					<dt>{m.release_monitoring_title()}</dt>
					<dd>
						{#if declaration.controlHealth}
							<Badge tone="ok">{m.driver_overview_monitored()}</Badge>
							<span class="secondary mono">
								{declaration.controlHealth.path} · {declaration.controlHealth.port}
							</span>
						{/if}
						{#if declaration.deviceHealth}
							<Badge tone="ok">{m.contact_title()}</Badge>
							<span class="secondary mono">
								{declaration.deviceHealth.path} · {declaration.deviceHealth.port}
							</span>
						{/if}
						{#if !declaration.controlHealth && !declaration.deviceHealth}
							<span class="with-help">
								<Badge tone="warn">{m.driver_overview_not_monitored()}</Badge>
								<HelpTip
									label={m.release_monitoring_title()}
									help={m.release_no_control_check_body()}
								/>
							</span>
						{/if}
					</dd>
					{#if record.source?.commit}
						<dt>{m.catalog_commit()}</dt>
						<dd>
							{#if record.source.directory}
								<!-- eslint-disable svelte/no-navigation-without-resolve -- the public repository, not an app route -->
								<a
									href={`${github}/${record.source.commit}/${record.source.directory}`}
									rel="noreferrer"
									target="_blank"
								>
									<code>{record.source.commit.slice(0, 12)}</code>
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							{:else}
								<code>{record.source.commit.slice(0, 12)}</code>
							{/if}
						</dd>
					{/if}
					{#if record.source?.directory}
						<dt>{m.catalog_directory()}</dt>
						<dd><code>{record.source.directory}</code></dd>
					{/if}
					<dt>{m.catalog_digest()}</dt>
					<dd>
						<span class="with-copy">
							<code title={record.image.digest}>{shortDigest(record.image.digest)}</code>
							<CopyButton value={record.image.digest} label={m.release_copy_digest()} />
						</span>
					</dd>
					<dt>{m.catalog_platform()}</dt>
					<dd><code>{record.image.platforms.join(', ')}</code></dd>
				</Facts>
			</DetailSection>
		</div>
	{/snippet}

	{#snippet inputsPanel()}
		<ReleaseInputs {declaration} />
	{/snippet}

	{#snippet devicesPanel()}
		{#if !deployments.data}
			<Loading label={m.deployments_loading()} />
		{:else if running.length}
			<DeploymentTable
				releases={[record]}
				rows={running}
				updates={new Map()}
				showInventory={running.some(
					(device) => device.approvalEvidence?.reason !== 'reader_not_configured'
				)}
			/>
		{:else}
			<p class="panel">{m.release_used_by_none()}</p>
		{/if}
	{/snippet}

	{#if session.isAdmin && retained.data}
		<RemoveReleaseDialog bind:open={removeOpen} release={record} onRemoved={removed} />
	{/if}
{/if}

<style>
	.overview {
		padding: var(--space-4) 0 var(--space-5);
	}

	.with-copy,
	.with-help {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}

	.secondary {
		margin-left: var(--space-2);
		color: var(--text-3);
		font-size: var(--text-sm);
	}

	.panel {
		padding: var(--space-4);
		color: var(--text-2);
	}
</style>
