<script lang="ts">
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<div class="content">
	{@render children()}
</div>

<style>
	/* The pages lay out their columns by the space they get, not by the viewport. */
	.content {
		container: settings / inline-size;
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		min-width: 0;
	}
</style>
