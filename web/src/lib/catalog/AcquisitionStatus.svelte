<script lang="ts">
	import { resolve } from '$app/paths';
	import { m } from '#lib/paraglide/messages.js';
	import Callout from '#lib/ui/Callout.svelte';
	import type { Acquisitions } from './acquisitions.svelte.js';

	let { acquisitions }: { acquisitions: Acquisitions } = $props();
	const outcome = $derived(acquisitions.outcome);
</script>

{#if acquisitions.problem}
	<Callout tone="fail" title={acquisitions.problem} live />
{:else if outcome}
	<Callout tone={outcome.tone} title={outcome.title} live>
		{#if outcome.body}<p>{outcome.body}</p>{/if}
		{#if !acquisitions.buildDriver}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved path plus query -->
			<a href={`${resolve('/(app)/activity')}?tab=downloads`}>{m.catalog_all_activity()}</a>
		{/if}
	</Callout>
{:else if acquisitions.notice}
	<Callout title={acquisitions.notice} live />
{:else if acquisitions.buildDriver && acquisitions.submitting}
	<Callout title={m.catalog_build_running({ driver: acquisitions.buildDriver })} live />
{/if}
