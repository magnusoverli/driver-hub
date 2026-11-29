<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import Card from '#lib/ui/Card.svelte';
	import Facts from '#lib/ui/Facts.svelte';
	import { getSession } from '#lib/session/session.svelte.js';
	import { getApi } from '#lib/api/context.js';
	import { unwrap } from '#lib/api/client.js';
	import { createQuery } from '@tanstack/svelte-query';
	import HubUpdate from '#lib/system/HubUpdate.svelte';

	const repo = 'https://github.com/magnusoverli/driver-hub';
	const session = getSession(),
		api = getApi();
	const build = createQuery(() => ({
		queryKey: ['running-build'],
		queryFn: () => unwrap(api.GET('/build'))
	}));
	const version = $derived(
		build.data?.version === 'development' ? m.about_local() : build.data?.version
	);
	const revision = $derived(build.data?.revision);
</script>

<svelte:head><title>{m.about_title()}</title></svelte:head>
<PageHeader title={m.about_title()} />
<div class="about">
	<Card title={m.about_build()}>
		<Facts>
			<dt>{m.about_version()}</dt>
			<dd>{version || '—'}</dd>
			{#if revision}
				<dt>{m.about_revision()}</dt>
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external source repository -->
				<dd><a href={`${repo}/commit/${revision}`}><code>{revision.slice(0, 12)}</code></a></dd>
			{/if}
		</Facts>
		<nav aria-label={m.about_links()}>
			{#if build.data?.version.startsWith('v')}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external release notes -->
				<a href={`${repo}/releases/tag/${encodeURIComponent(build.data.version)}`}>
					{m.about_notes()}
				</a>
			{/if}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external operations guide -->
			<a href={`${repo}/blob/${revision || 'main'}/OPERATIONS.md`}>{m.about_operations()}</a>
		</nav>
	</Card>
	{#if session.isAdmin}
		<Card title={m.update_heading()}><div class="updates"><HubUpdate about /></div></Card>
	{/if}
</div>

<style>
	.about {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
		align-items: start;
		gap: var(--space-4);
		max-width: 64rem;
	}
	nav {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2) var(--space-4);
		border-top: 1px solid var(--border);
		margin-top: var(--space-4);
		padding-top: var(--space-3);
	}
	.updates {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
</style>
