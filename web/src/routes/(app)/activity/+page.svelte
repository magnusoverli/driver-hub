<script lang="ts">
	import Activity from '@lucide/svelte/icons/activity';
	import SearchX from '@lucide/svelte/icons/search-x';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { resolve } from '$app/paths';
	import { getApi } from '#lib/api/context.js';
	import { catalogKeys } from '#lib/catalog/queries.js';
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
	import Card from '#lib/ui/Card.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import FilterTabs from '#lib/ui/FilterTabs.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import Tabs from '#lib/ui/Tabs.svelte';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { deploymentKeys } from '#lib/deployments/queries.js';
	import { deviceName } from '#lib/deployments/view.js';
	import EventsTable from '#lib/events/EventsTable.svelte';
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

	// Device changes first: who did what to which device. Downloads and builds second.
	const TABS = ['changes', 'downloads'] as const;
	type Tab = (typeof TABS)[number];
	let tab = $state<Tab>(
		TABS.find((value) => value === new URL(location.href).searchParams.get('tab')) ?? 'changes'
	);
	$effect(() => {
		const next = tab === 'changes' ? '' : `?tab=${tab}`;
		if (next === location.search) return;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve()d path plus query
		void replaceState(`${resolve('/(app)/activity')}${next}`, page.state);
	});
	const cluster = $derived(capabilities.data?.nomadConfigured === true);
	const events = createQuery(() => ({ ...eventsQuery(api), enabled: tab === 'changes' }));
	// Current names, so events link to devices under the name operators know them by now.
	const directory = createQuery(() => ({
		queryKey: [...deploymentKeys.all, 'directory'],
		queryFn: async () => (await unwrap(api.GET('/deployments/directory'))).devices,
		enabled: cluster && tab === 'changes'
	}));
	const names = $derived(
		new Map((directory.data ?? []).map((device) => [device.nodeId, deviceName(device)]))
	);

	let filter = $state<OperationFilter>('all');
	const all = $derived(operations.data ?? []);
	const visible = $derived(all.filter((operation) => matchesOperationFilter(operation, filter)));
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

<Card flush>
	<Tabs
		bind:value={() => tab, (next) => (tab = next as Tab)}
		label={m.activity_tabs_label()}
		tabs={[
			{ value: 'changes', label: m.activity_tab_changes(), panel: changesPanel },
			{ value: 'downloads', label: m.activity_tab_downloads(), panel: downloadsPanel }
		]}
	/>
</Card>

{#snippet changesPanel()}
	{#if events.data?.length}
		<EventsTable events={events.data} showDevice {names} />
	{:else if events.error}
		<p class="panel-note">{m.deployment_panel_error({ detail: events.error.message })}</p>
	{:else if events.data}
		<EmptyState icon={Activity} title={m.events_empty()} />
	{:else}
		<Loading label={m.events_loading()} />
	{/if}
	<p class="panel-note footnote">{m.events_note()}</p>
{/snippet}

{#snippet downloadsPanel()}
	{#if capabilities.error}
		<Callout tone="fail" title={m.activity_error_title()} live>
			{capabilities.error.message}
		</Callout>
	{:else if !capabilities.data}
		<Loading label={m.activity_loading()} />
	{:else if !available}
		<EmptyState icon={Activity} title={m.activity_unavailable_title()}>
			<p>{m.activity_unavailable_body()}</p>
		</EmptyState>
	{:else if operations.error && !operations.data}
		<Callout tone="fail" title={m.activity_error_title()} live>{operations.error.message}</Callout>
		<div>
			<Button onclick={() => operations.refetch()} busy={operations.isFetching}>
				{m.common_retry()}
			</Button>
		</div>
	{:else if !operations.data}
		<Loading label={m.activity_loading()} />
	{:else if all.length === 0}
		<EmptyState icon={Activity} title={m.activity_empty_title()}>
			<p>{m.activity_empty_body()}</p>
			{#snippet actions()}
				<Button href={resolve('/(app)/catalog')}>{m.activity_open_catalog()}</Button>
			{/snippet}
		</EmptyState>
	{:else}
		{#if operations.error}
			<Callout tone="warn" title={m.deployments_stale_title()} live>
				{m.deployments_stale_body({ detail: operations.error.message })}
			</Callout>
		{/if}
		{#if interrupted}
			<Callout tone="warn" title={m.activity_interrupted_title({ count: interrupted })}>
				{m.activity_interrupted_body()}
			</Callout>
		{/if}
		<div class="toolbar">
			<FilterTabs label={m.activity_filter_label()} items={filterItems} bind:value={filter} />
		</div>
		{#if visible.length}
			<OperationsTable
				operations={visible}
				asOf={operations.dataUpdatedAt}
				label={m.activity_table_label()}
			/>
		{:else}
			<EmptyState icon={SearchX} title={m.activity_no_match_title()}>
				{#snippet actions()}
					<Button onclick={() => (filter = 'all')}>{m.activity_show_all()}</Button>
				{/snippet}
			</EmptyState>
		{/if}
		<p class="panel-note footnote">{m.activity_footnote()}</p>
	{/if}
{/snippet}

<style>
	.toolbar {
		padding: var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--border);
	}

	.panel-note {
		padding: var(--space-4);
		color: var(--text-2);
	}

	.footnote {
		color: var(--text-3);
		font-size: var(--text-sm);
	}

	.panel-note.footnote {
		padding-top: 0;
	}
</style>
