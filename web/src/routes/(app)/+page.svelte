<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import { createQuery } from '@tanstack/svelte-query';
	import { resolve } from '$app/paths';
	import { getApi } from '#lib/api/context.js';
	import { errorMessage } from '#lib/api/messages.js';
	import { retainedQuery } from '#lib/catalog/queries.js';
	import DeploymentTable from '#lib/deployments/DeploymentTable.svelte';
	import { freshObservations } from '#lib/deployments/observations.svelte.js';
	import { deploymentsQuery, updatesQuery } from '#lib/deployments/queries.js';
	import {
		deviceName,
		filterQuery,
		matchesFilter,
		sortByName,
		updateHints,
		type DeploymentFilter
	} from '#lib/deployments/view.js';
	import EventsTable from '#lib/events/EventsTable.svelte';
	import { eventsQuery } from '#lib/events/queries.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getSession } from '#lib/session/session.svelte.js';
	import {
		capabilitiesQuery,
		imageDistributionQuery,
		nomadConnectionQuery
	} from '#lib/system/queries.js';
	import { siteReadiness } from '#lib/system/readiness.js';
	import ReadinessList from '#lib/system/ReadinessList.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Card from '#lib/ui/Card.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import StatTile from '#lib/ui/StatTile.svelte';

	/** Recent changes shown here; Activity has the rest. */
	const RECENT_EVENTS = 8;

	const api = getApi();
	const session = getSession();
	const capabilities = createQuery(() => capabilitiesQuery(api));
	const nomad = createQuery(() => nomadConnectionQuery(api));
	const images = createQuery(() => imageDistributionQuery(api));
	const cluster = $derived(capabilities.data?.nomadConfigured === true);
	const deployments = createQuery(() => deploymentsQuery(api));
	const updates = createQuery(() => ({ ...updatesQuery(api), enabled: cluster }));
	const retained = createQuery(() => ({ ...retainedQuery(api), enabled: cluster }));
	const events = createQuery(() => eventsQuery(api));

	const environment = $derived(
		siteReadiness({
			capabilities: capabilities.data,
			nomad: nomad.data,
			nomadError: nomad.error,
			images: images.data,
			imagesError: images.error
		})
	);

	const readRows = freshObservations(() => sortByName(deployments.data ?? []));
	const rows = $derived(readRows());
	const hints = $derived(updateHints(rows, updates.data ?? [], retained.data ?? []));
	const count = (filter: DeploymentFilter) =>
		rows.filter((row) => matchesFilter(row, filter, hints)).length;
	const attention = $derived(rows.filter((row) => matchesFilter(row, 'attention', hints)));
	const inventoryRead = $derived(
		rows.some((row) => row.approvalEvidence?.reason !== 'reader_not_configured')
	);
	const names = $derived(new Map(rows.map((row) => [row.nodeId, deviceName(row)])));
	const recent = $derived((events.data ?? []).slice(0, RECENT_EVENTS));

	const devices = resolve('/(app)/devices');
	const tiles = $derived<
		{ filter: DeploymentFilter; label: string; tone?: 'ok' | 'fail' | 'accent' }[]
	>([
		{ filter: 'all', label: m.dashboard_tile_devices() },
		{ filter: 'running', label: m.devices_filter_running(), tone: 'ok' },
		{ filter: 'stopped', label: m.devices_filter_stopped() },
		{
			filter: 'attention',
			label: m.devices_filter_attention(),
			tone: attention.length ? 'fail' : undefined
		},
		{ filter: 'updates', label: m.devices_filter_updates(), tone: 'accent' }
	]);
</script>

<PageHeader title={m.dashboard_title()}>
	{#snippet actions()}
		{#if session.isAdmin && cluster}
			<Button variant="primary" icon={Plus} href={resolve('/(app)/devices/new')}>
				{m.devices_add()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

{#if deployments.error && !deployments.data}
	<Callout tone="fail" title={m.devices_error_title()} live>
		{errorMessage(deployments.error)}
	</Callout>
{/if}

<div class="tiles" aria-label={m.dashboard_tiles_label()} role="group">
	{#each tiles as tile (tile.filter)}
		<StatTile
			label={tile.label}
			value={deployments.data ? count(tile.filter) : '—'}
			tone={tile.tone && count(tile.filter) > 0 ? tile.tone : 'neutral'}
			href={`${devices}${filterQuery('', tile.filter)}`}
		/>
	{/each}
</div>

<div class="grid">
	<Card title={m.dashboard_attention_title()} flush>
		{#snippet actions()}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve()d path plus query -->
			<a class="more" href={`${devices}${filterQuery('', 'attention')}`}>
				{m.dashboard_open_devices()}
			</a>
		{/snippet}
		{#if !deployments.data}
			<Loading label={m.devices_loading()} />
		{:else if attention.length}
			<DeploymentTable rows={attention} updates={hints} showInventory={inventoryRead} compact />
		{:else}
			<p class="empty">
				{rows.length ? m.dashboard_attention_none() : m.devices_empty_title()}
			</p>
		{/if}
	</Card>

	<Card title={m.dashboard_environment_title()} flush>
		<ReadinessList items={environment} showSettings />
	</Card>
</div>

<Card title={m.dashboard_recent_title()} flush>
	{#snippet actions()}
		<a class="more" href={resolve('/(app)/activity')}>{m.dashboard_open_activity()}</a>
	{/snippet}
	{#if events.error}
		<p class="empty">{errorMessage(events.error)}</p>
	{:else if !events.data}
		<Loading label={m.events_loading()} />
	{:else if recent.length}
		<EventsTable events={recent} showDevice {names} />
	{:else}
		<p class="empty">{m.events_empty()}</p>
	{/if}
</Card>

<style>
	.tiles {
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1fr));
		gap: var(--space-3);
	}

	/* Side by side only where the device table keeps its columns; stacked otherwise. */
	.grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-items: start;
		gap: var(--space-5);
	}

	@media (min-width: 100rem) {
		.grid {
			grid-template-columns: minmax(0, 2fr) minmax(22rem, 1fr);
		}
	}

	.empty {
		padding: var(--space-4);
		color: var(--text-2);
	}

	.more {
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	@media (max-width: 48rem) {
		.tiles {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
