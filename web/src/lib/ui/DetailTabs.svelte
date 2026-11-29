<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import Card from './Card.svelte';
	import Tabs from './Tabs.svelte';

	type Tab = { value: string; label: string; count?: number; panel: Snippet };
	type Props = {
		label: string;
		tabs: Tab[];
		/** The open tab; kept in the address as ?tab=, so links can point at a tab. */
		value?: string;
	};

	let { label, tabs, value = $bindable() }: Props = $props();

	// Read once from the address: after going back, it carries the tab that was last shown. A tab
	// that depends on data, such as one only administrators get, may appear after the page loads,
	// so the requested one is kept and the first tab shows until it does.
	const first = untrack(() => tabs[0]?.value ?? '');
	value ??= new URL(location.href).searchParams.get('tab') ?? first;
	const shown = $derived(tabs.some((tab) => tab.value === value) ? value : first);

	$effect(() => {
		const url = new URL(location.href);
		if (value === first) url.searchParams.delete('tab');
		else if (value) url.searchParams.set('tab', value);
		const next = `${url.pathname}${url.search}`;
		untrack(() => {
			if (next === `${location.pathname}${location.search}`) return;
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- the current address
			void replaceState(next, page.state);
		});
	});
</script>

<div class="detail-tabs">
	<Card flush>
		<Tabs {label} {tabs} bind:value={() => shown ?? first, (next: string) => (value = next)} />
	</Card>
</div>
