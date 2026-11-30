<script lang="ts">
	import Activity from '@lucide/svelte/icons/activity';
	import SearchX from '@lucide/svelte/icons/search-x';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { resolve } from '$app/paths';
	import { getApi } from '#lib/api/context.js';
	import { catalogKeys, retainedQuery } from '#lib/catalog/queries.js';
	import {
		matchesOperationFilter,
		OPERATION_FILTERS,
		operationsQuery,
		type OperationFilter
	} from '#lib/operations/operations.js';
	import OperationsTable from '#lib/operations/OperationsTable.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { POLL_INTERVAL_MS } from '#lib/query/client.js';
	import { capabilitiesQuery } from '#lib/system/queries.js';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import DetailTabs from '#lib/ui/DetailTabs.svelte';
	import HelpTip from '#lib/ui/HelpTip.svelte';
	import ListToolbar from '#lib/ui/ListToolbar.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import { deploymentKeys } from '#lib/deployments/queries.js';
	import { deviceName } from '#lib/deployments/view.js';
	import EventsTable from '#lib/events/EventsTable.svelte';
	import { eventActionLabel, eventActor, eventNeedsAttention } from '#lib/events/labels.js';
	import type { DeploymentEvent } from '#lib/events/queries.js';
	import { eventsQuery } from '#lib/events/queries.js';
	import { unwrap } from '#lib/api/client.js';

	const api = getApi();
	const queryClient = useQueryClient();
	const capabilities = createQuery(() => capabilitiesQuery(api));
	const available = $derived(capabilities.data?.asyncAcquisition === true);
	// Polled while open, so work another operator starts shows up too.
	const operations = createQuery(() => ({
		...operationsQuery(api, POLL_INTERVAL_MS),
		enabled: available
	}));

	// Device changes first: who did what to which device. Downloads and builds second. The open
	// tab is kept in the address by the tabs.
	let tab = $state<string>();
	const events = createQuery(() => ({ ...eventsQuery(api), enabled: tab === 'changes' }));
	// Current names, so events link to devices under the name operators know them by now.
	const directory = createQuery(() => ({
		queryKey: [...deploymentKeys.all, 'directory'],
		queryFn: async () => (await unwrap(api.GET('/deployments/directory'))).devices,
		enabled: tab === 'changes'
	}));
	const names = $derived(
		new Map((directory.data ?? []).map((device) => [device.nodeId, deviceName(device)]))
	);

	const CHANGE_FILTERS = ['all', 'pending', 'problems'] as const;
	type ChangeFilter = (typeof CHANGE_FILTERS)[number];
	let changeSearch = $state('');
	let changeFilter = $state<ChangeFilter>('all');
	const allEvents = $derived(events.data ?? []);
	const matchesChange = (event: DeploymentEvent, value: ChangeFilter) =>
		value === 'all' ||
		(value === 'pending' ? event.result?.state === 'pending' : eventNeedsAttention(event));
	const matchesChangeSearch = (event: DeploymentEvent) => {
		const needle = changeSearch.trim().toLocaleLowerCase();
		if (!needle) return true;
		return [
			names.get(event.nodeId) ?? event.label ?? '',
			event.nodeId,
			eventActionLabel(event),
			eventActor(event.actor),
			event.driverId ?? ''
		].some((value) => value.toLocaleLowerCase().includes(needle));
	};
	const visibleEvents = $derived(
		allEvents.filter((event) => matchesChange(event, changeFilter) && matchesChangeSearch(event))
	);
	const changeFilters = $derived(
		CHANGE_FILTERS.map((value) => ({
			value,
			label:
				value === 'all'
					? m.activity_filter_all()
					: value === 'pending'
						? m.event_result_pending()
						: m.activity_filter_problems(),
			count: allEvents.filter((event) => matchesChange(event, value)).length
		}))
	);

	let search = $state('');
	let filter = $state<OperationFilter>('all');
	const all = $derived(operations.data ?? []);
	const retained = createQuery(() => ({
		...retainedQuery(api),
		enabled:
			tab === 'downloads' &&
			all.some((op) => op.kind === 'build' && op.release && !op.release.softwareVersion)
	}));
	const matchesOperationSearch = (operation: (typeof all)[number]) => {
		const needle = search.trim().toLocaleLowerCase();
		if (!needle) return true;
		return [operation.target?.driverId, operation.target?.version, operation.kind].some((value) =>
			value?.toLocaleLowerCase().includes(needle)
		);
	};
	const visible = $derived(
		all.filter(
			(operation) => matchesOperationFilter(operation, filter) && matchesOperationSearch(operation)
		)
	);
	const filterLabels: Record<OperationFilter, () => string> = {
		all: m.activity_filter_all,
		running: m.activity_filter_running,
		problems: m.activity_filter_problems,
		succeeded: m.activity_filter_succeeded
	};
	const filterItems = $derived(
		OPERATION_FILTERS.map((value) => ({
			value,
			label: filterLabels[value](),
			count: all.filter((operation) => matchesOperationFilter(operation, value)).length
		}))
	);
	const interrupted = $derived(all.filter((operation) => operation.state === 'interrupted').length);

	// A finished download or build adds a retained release; show it wherever releases are listed.
	const finished = $derived(
		all
			.filter((operation) => operation.state === 'succeeded')
			.map((operation) => operation.id)
			.join()
	);
	$effect(() => {
		if (finished) void queryClient.invalidateQueries({ queryKey: catalogKeys.retained() });
	});
</script>

<PageHeader title={m.nav_activity()} />

<DetailTabs
	bind:value={tab}
	label={m.activity_tabs_label()}
	tabs={[
		{
			value: 'changes',
			label: m.activity_tab_changes(),
			count: events.data?.length,
			panel: changesPanel
		},
		{
			value: 'downloads',
			label: m.activity_tab_downloads(),
			count: operations.data?.length,
			panel: downloadsPanel
		}
	]}
/>

{#snippet changesPanel()}
	<ListToolbar
		searchLabel={m.activity_search_changes()}
		searchPlaceholder={m.activity_search_changes()}
		bind:search={changeSearch}
		filterLabel={m.activity_filter_label()}
		filters={changeFilters}
		bind:filter={changeFilter}
		alert="problems"
	>
		{#snippet end()}
			<span>{m.list_count({ shown: visibleEvents.length, total: allEvents.length })}</span>
			<HelpTip label={m.activity_tab_changes()} help={m.events_note()} />
		{/snippet}
	</ListToolbar>
	{#if events.error}
		<p class="panel-note">{m.deployment_panel_error({ detail: events.error.message })}</p>
	{:else if !events.data}
		<Loading label={m.events_loading()} />
	{:else if visibleEvents.length}
		<EventsTable events={visibleEvents} showDevice {names} />
	{:else if allEvents.length}
		<EmptyState icon={SearchX} title={m.activity_no_match_title()}>
			{#snippet actions()}
				<Button
					onclick={() => {
						changeSearch = '';
						changeFilter = 'all';
					}}
				>
					{m.activity_show_all()}
				</Button>
			{/snippet}
		</EmptyState>
	{:else}
		<EmptyState icon={Activity} title={m.events_empty()} />
	{/if}
{/snippet}

{#snippet downloadsPanel()}
	{#if capabilities.error}
		<div class="panel-note">
			<Callout tone="fail" title={m.activity_error_title()} live>
				{capabilities.error.message}
			</Callout>
		</div>
	{:else if !capabilities.data}
		<Loading label={m.activity_loading()} />
	{:else if !available}
		<EmptyState icon={Activity} title={m.activity_unavailable_title()}>
			<p>{m.activity_unavailable_body()}</p>
		</EmptyState>
	{:else if operations.error && !operations.data}
		<div class="panel-note">
			<Callout tone="fail" title={m.activity_error_title()} live>
				{operations.error.message}
			</Callout>
			<Button onclick={() => operations.refetch()} busy={operations.isFetching}>
				{m.common_retry()}
			</Button>
		</div>
	{:else if !operations.data}
		<Loading label={m.activity_loading()} />
	{:else if all.length === 0}
		<EmptyState icon={Activity} title={m.activity_empty_title()}>
			{#snippet actions()}
				<Button href={resolve('/(app)/drivers')}>{m.activity_open_catalog()}</Button>
			{/snippet}
		</EmptyState>
	{:else}
		{#if operations.error}
			<div class="panel-note">
				<Callout tone="warn" title={m.deployments_stale_title()} live>
					{m.deployments_stale_body({ detail: operations.error.message })}
				</Callout>
			</div>
		{:else if interrupted}
			<div class="panel-note">
				<Callout tone="warn" title={m.activity_interrupted_title({ count: interrupted })}>
					{m.activity_interrupted_body()}
				</Callout>
			</div>
		{/if}
		<ListToolbar
			searchLabel={m.activity_search_downloads()}
			searchPlaceholder={m.activity_search_downloads()}
			bind:search
			filterLabel={m.activity_filter_label()}
			filters={filterItems}
			bind:filter
			alert="problems"
		>
			{#snippet end()}
				<span>{m.list_count({ shown: visible.length, total: all.length })}</span>
				<HelpTip label={m.activity_tab_downloads()} help={m.activity_footnote()} />
			{/snippet}
		</ListToolbar>
		{#if visible.length}
			<OperationsTable
				retained={retained.data ?? []}
				operations={visible}
				asOf={operations.dataUpdatedAt}
				label={m.activity_table_label()}
			/>
		{:else}
			<EmptyState icon={SearchX} title={m.activity_no_match_title()}>
				{#snippet actions()}
					<Button
						onclick={() => {
							search = '';
							filter = 'all';
						}}
					>
						{m.activity_show_all()}
					</Button>
				{/snippet}
			</EmptyState>
		{/if}
	{/if}
{/snippet}

<style>
	.panel-note {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-4);
		color: var(--text-2);
	}
</style>
