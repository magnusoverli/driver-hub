<script lang="ts">
	import { untrack } from 'svelte';
	import Layers from '@lucide/svelte/icons/layers';
	import Plus from '@lucide/svelte/icons/plus';
	import SearchX from '@lucide/svelte/icons/search-x';
	import { createQuery } from '@tanstack/svelte-query';
	import { goto, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { getApi } from '#lib/api/context.js';
	import { errorMessage } from '#lib/api/messages.js';
	import { retainedQuery } from '#lib/catalog/queries.js';
	import DeploymentTable from '#lib/deployments/DeploymentTable.svelte';
	import { freshObservations } from '#lib/deployments/observations.svelte.js';
	import { deploymentsQuery, updatesQuery } from '#lib/deployments/queries.js';
	import BulkActionDialog from '#lib/deployments/BulkActionDialog.svelte';
	import { BULK_ACTIONS, bulkEligible, type BulkAction } from '#lib/deployments/bulk.js';
	import type { DeploymentSummary } from '#lib/deployments/queries.js';
	import {
		DEPLOYMENT_FILTERS,
		filterQuery,
		matchesFilter,
		matchesSearch,
		sortByName,
		updateHints,
		type DeploymentFilter
	} from '#lib/deployments/view.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getSession } from '#lib/session/session.svelte.js';
	import { takeLanding } from '#lib/shell/landing.js';
	import { getNotices } from '#lib/shell/notices.js';
	import { capabilitiesQuery } from '#lib/system/queries.js';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Card from '#lib/ui/Card.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import FilterTabs from '#lib/ui/FilterTabs.svelte';
	import SearchField from '#lib/ui/SearchField.svelte';
	import { clock } from '#lib/time/clock.svelte.js';
	import { formatRelative } from '#lib/time/format.js';
	import { useQueryClient } from '@tanstack/svelte-query';
	import { deploymentKeys } from '#lib/deployments/queries.js';
	import { eventKeys } from '#lib/events/queries.js';

	const api = getApi();
	const session = getSession();
	// Outcomes of actions that led here, such as deleting a device.
	const notices = getNotices().take('/(app)');
	const capabilities = createQuery(() => capabilitiesQuery(api));
	// Without a cluster the manager has no devices to list and answers 503.
	const cluster = $derived(capabilities.data?.nomadConfigured === true);
	const deployments = createQuery(() => ({ ...deploymentsQuery(api), enabled: cluster }));
	const updates = createQuery(() => ({ ...updatesQuery(api), enabled: cluster }));
	const retained = createQuery(() => ({ ...retainedQuery(api), enabled: cluster }));

	// Setting up the site happens in Settings. An administrator who opens Hub on a site
	// without a cluster starts there, once; later visits to Devices stay here.
	const landed = takeLanding('/(app)');
	$effect(() => {
		if (landed && session.isAdmin && capabilities.data && !cluster) {
			void goto(resolve('/(app)/settings'), { replaceState: true });
		}
	});

	// The filter lives in the address, so returning from a device restores the same view.
	// Read from the browser's address: after going back, it carries the view that was last shown.
	const initial = new URL(location.href).searchParams;
	let search = $state(initial.get('q') ?? '');
	let filter = $state<DeploymentFilter>(
		DEPLOYMENT_FILTERS.find((value) => value === initial.get('show')) ?? 'all'
	);

	// Depends on the filter only: replacing the history entry updates the page store, and
	// reading that here would run this effect again.
	$effect(() => {
		const next = filterQuery(search, filter);
		untrack(() => {
			if (next === location.search) return;
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve()d path plus query
			void replaceState(`${resolve('/(app)')}${next}`, page.state);
		});
	});

	const sorted = $derived(sortByName(deployments.data ?? []));
	const readRows = freshObservations(() => sorted);
	const rows = $derived(readRows());
	const hints = $derived(updateHints(rows, updates.data ?? [], retained.data ?? []));
	const visible = $derived(
		rows.filter((row) => matchesFilter(row, filter, hints) && matchesSearch(row, search))
	);
	const filterLabels: Record<DeploymentFilter, () => string> = {
		all: m.devices_filter_all,
		attention: m.devices_filter_attention,
		running: m.devices_filter_running,
		stopped: m.devices_filter_stopped,
		updates: m.devices_filter_updates
	};
	const filters = $derived(
		DEPLOYMENT_FILTERS.map((value) => ({
			value,
			label: filterLabels[value](),
			count: rows.filter((row) => matchesFilter(row, value, hints)).length
		}))
	);
	const attentionCount = $derived(filters.find((item) => item.value === 'attention')?.count ?? 0);

	// Selection survives filtering and polling; rows that disappear drop out of it.
	let selected = $state<string[]>([]);
	const selectedRows = $derived(rows.filter((row) => selected.includes(row.nodeId)));
	let bulkOpen = $state(false);
	let bulkAction = $state<BulkAction>('start');
	let bulkRows = $state<DeploymentSummary[]>([]);
	const queryClient = useQueryClient();

	function runAction(action: BulkAction, targets: DeploymentSummary[]) {
		bulkAction = action;
		bulkRows = targets;
		bulkOpen = true;
	}

	function bulkApplied() {
		selected = [];
		void queryClient.invalidateQueries({ queryKey: deploymentKeys.all });
		void queryClient.invalidateQueries({ queryKey: eventKeys.all });
	}

	const bulkLabels: Record<BulkAction, () => string> = {
		start: m.action_start,
		stop: m.action_stop,
		restart: m.action_restart,
		update: m.bulk_update_latest
	};
	const canAdd = $derived(session.isAdmin && cluster);
	const addDevice = resolve('/(app)/devices/new');

	function clearFilters() {
		search = '';
		filter = 'all';
	}
</script>

<PageHeader title={m.devices_title()}>
	{#snippet actions()}
		{#if canAdd}
			<Button variant="primary" icon={Plus} href={addDevice}>{m.devices_add()}</Button>
		{/if}
	{/snippet}
</PageHeader>

{#each notices as notice, index (index)}
	<Callout tone={notice.tone} title={notice.title} live>{notice.body}</Callout>
{/each}

{#if capabilities.error}
	<Callout tone="fail" title={m.devices_error_title()} live>
		{errorMessage(capabilities.error)}
	</Callout>
{:else if !capabilities.data}
	<Card><Loading label={m.devices_loading()} /></Card>
{:else if !cluster}
	<!-- Nothing to list until the site has a cluster; setting it up is done in Settings. -->
	<Card>
		<EmptyState icon={Layers} title={m.devices_empty_title()}>
			<p>{session.isAdmin ? m.devices_no_site_admin() : m.devices_no_site_viewer()}</p>
			{#snippet actions()}
				{#if session.isAdmin}
					<Button variant="primary" href={resolve('/(app)/settings')}>
						{m.devices_open_site_setup()}
					</Button>
				{/if}
			{/snippet}
		</EmptyState>
	</Card>
{:else if deployments.error && !deployments.data}
	<Callout tone="fail" title={m.devices_error_title()} live>
		<p>{errorMessage(deployments.error)}</p>
	</Callout>
	<div>
		<Button onclick={() => deployments.refetch()} busy={deployments.isFetching}>
			{m.common_retry()}
		</Button>
	</div>
{:else if !deployments.data}
	<Card><Loading label={m.devices_loading()} /></Card>
{:else if !rows.length}
	<Card>
		<EmptyState icon={Layers} title={m.devices_empty_title()}>
			<p>{session.isAdmin ? m.devices_empty_admin() : m.devices_empty_viewer()}</p>
			{#snippet actions()}
				{#if canAdd}
					<Button variant="primary" icon={Plus} href={addDevice}>{m.devices_add()}</Button>
				{/if}
			{/snippet}
		</EmptyState>
	</Card>
{:else}
	{#if deployments.error}
		<Callout tone="warn" title={m.deployments_stale_title()} live>
			{m.deployments_stale_body({ detail: errorMessage(deployments.error) })}
		</Callout>
	{/if}
	<Card flush>
		<div class="toolbar">
			<SearchField
				class="search"
				label={m.deployments_search_label()}
				placeholder={m.deployments_search_placeholder()}
				bind:value={search}
			/>
			<div class={['filters', { alert: attentionCount > 0 }]}>
				<FilterTabs label={m.devices_filter_label()} items={filters} bind:value={filter} />
			</div>
			{#if deployments.dataUpdatedAt}
				<span class="updated" role="status">
					{m.deployments_updated({
						time: formatRelative(new Date(deployments.dataUpdatedAt).toISOString(), clock.now)
					})}
				</span>
			{/if}
		</div>
		{#if selectedRows.length}
			<div class="bulk-bar" role="toolbar" aria-label={m.bulk_actions_label()}>
				<span class="bulk-count">{m.bulk_selected({ count: selectedRows.length })}</span>
				{#each BULK_ACTIONS as action (action)}
					{@const count = bulkEligible(action, selectedRows, hints)}
					<Button size="sm" disabled={count === 0} onclick={() => runAction(action, selectedRows)}>
						{bulkLabels[action]()}{count ? ` (${count})` : ''}
					</Button>
				{/each}
				<Button size="sm" variant="ghost" onclick={() => (selected = [])}>{m.bulk_clear()}</Button>
			</div>
		{/if}
		{#if visible.length}
			<DeploymentTable
				rows={visible}
				updates={hints}
				bind:selected
				onAction={runAction}
				canApply={session.isAdmin}
			/>
		{:else}
			<EmptyState icon={SearchX} title={m.deployments_no_match_title()}>
				<p>{m.deployments_no_match_body()}</p>
				{#snippet actions()}
					<Button onclick={clearFilters}>{m.deployments_clear_filters()}</Button>
				{/snippet}
			</EmptyState>
		{/if}
	</Card>
	<p class="results">
		{m.deployments_showing({ shown: visible.length, total: rows.length })}
	</p>
	<BulkActionDialog
		bind:open={bulkOpen}
		action={bulkAction}
		rows={bulkRows}
		updates={hints}
		canApply={session.isAdmin}
		onApplied={bulkApplied}
	/>
{/if}

<style>
	.toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3) var(--space-4);
		padding: var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--border);
	}

	.toolbar :global(.search) {
		flex: 1 1 14rem;
		max-width: 22rem;
	}

	.filters.alert :global(.filter-tab[data-value='attention']),
	.filters.alert :global(.filter-tab[data-value='attention'] .filter-count) {
		color: var(--fail);
	}

	.updated {
		margin-left: auto;
		color: var(--text-3);
		font-size: var(--text-sm);
		white-space: nowrap;
	}

	.bulk-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		border-bottom: 1px solid var(--border);
		background: var(--accent-soft);
	}

	.bulk-count {
		margin-right: var(--space-2);
		font-weight: var(--weight-semibold);
	}

	.results {
		margin-top: calc(-1 * var(--space-2));
		color: var(--text-3);
		font-size: var(--text-sm);
	}
</style>
