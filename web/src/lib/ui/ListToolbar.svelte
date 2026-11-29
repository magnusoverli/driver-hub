<script lang="ts" generics="T extends string">
	import type { Snippet } from 'svelte';
	import FilterTabs from './FilterTabs.svelte';
	import SearchField from './SearchField.svelte';

	/**
	 * The one toolbar every list uses: search, filter tabs, then whatever the list adds (such as
	 * an option or when it was updated) at the end. Everything but the search is optional.
	 */
	type Props = {
		searchLabel: string;
		searchPlaceholder?: string;
		search?: string;
		filterLabel?: string;
		filters?: { value: T; label: string; count?: number }[];
		filter?: T;
		/** A filter shown in the failure colour while it counts anything, such as "Needs attention". */
		alert?: T;
		end?: Snippet;
	};

	let {
		searchLabel,
		searchPlaceholder,
		search = $bindable(''),
		filterLabel,
		filters,
		filter = $bindable(),
		alert,
		end
	}: Props = $props();

	const alerting = $derived(
		alert !== undefined && (filters?.find((item) => item.value === alert)?.count ?? 0) > 0
	);
</script>

<div class="list-toolbar">
	<SearchField
		class="list-search"
		label={searchLabel}
		placeholder={searchPlaceholder}
		bind:value={search}
	/>
	{#if filters && filterLabel && filter !== undefined}
		<div class="filters" data-alert={alerting ? alert : undefined}>
			<FilterTabs label={filterLabel} items={filters} bind:value={filter} />
		</div>
	{/if}
	{#if end}<div class="end">{@render end()}</div>{/if}
</div>

<style>
	.list-toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3) var(--space-4);
		padding: var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--border);
	}

	.list-toolbar :global(.list-search) {
		flex: 1 1 14rem;
		max-width: 22rem;
	}

	.filters[data-alert='attention'] :global(.filter-tab[data-value='attention']),
	.filters[data-alert='attention'] :global(.filter-tab[data-value='attention'] .filter-count),
	.filters[data-alert='problems'] :global(.filter-tab[data-value='problems']),
	.filters[data-alert='problems'] :global(.filter-tab[data-value='problems'] .filter-count) {
		color: var(--fail);
	}

	.end {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
		margin-left: auto;
		color: var(--text-3);
		font-size: var(--text-sm);
		white-space: nowrap;
	}
</style>
