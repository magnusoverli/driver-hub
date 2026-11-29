<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';

	/** The way back to the list a resource belongs to, above its page header. */
	let { href, label }: { href: string; label: string } = $props();
</script>

<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- callers pass a resolve()d path -->
<a class="back-link" {href}>
	<ArrowLeft size={15} aria-hidden="true" />
	{label}
</a>

<style>
	.back-link {
		display: inline-flex;
		align-items: center;
		align-self: flex-start;
		gap: var(--space-2);
		margin-bottom: calc(-1 * var(--space-3));
		color: var(--text-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		text-decoration: none;
	}

	.back-link:hover {
		color: var(--text);
	}
</style>
