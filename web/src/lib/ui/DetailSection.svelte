<script lang="ts">
	import type { Snippet } from 'svelte';

	/** A titled group of facts inside a resource's tab, with an optional action such as Edit. */
	type Props = { title: string; actions?: Snippet; children: Snippet };

	let { title, actions, children }: Props = $props();
	const id = $props.id();
</script>

<section class="detail-section" aria-labelledby={id}>
	<div class="head">
		<h2 {id}>{title}</h2>
		{#if actions}<div class="actions">{@render actions()}</div>{/if}
	</div>
	<div class="body">{@render children()}</div>
</section>

<style>
	.detail-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		min-width: 0;
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		min-height: 2rem;
		padding: 0 var(--space-4);
	}

	h2 {
		color: var(--text-3);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.actions {
		display: flex;
		gap: var(--space-2);
	}

	.body {
		padding: 0 var(--space-4);
	}
</style>
