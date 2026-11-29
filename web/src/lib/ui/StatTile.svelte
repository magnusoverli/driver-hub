<script lang="ts">
	type Props = {
		label: string;
		value: number | string;
		/** Colours the value when it needs an operator's attention. */
		tone?: 'neutral' | 'ok' | 'fail' | 'accent';
		/** Opens the list the number counts. */
		href?: string;
	};

	let { label, value, tone = 'neutral', href }: Props = $props();
</script>

<svelte:element this={href ? 'a' : 'div'} class="tile" data-tone={tone} {href}>
	<span class="value">{value}</span>
	<span class="label">{label}</span>
</svelte:element>

<style>
	.tile {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
		padding: var(--space-4);
		border-radius: var(--radius-lg);
		background: var(--surface);
		box-shadow: var(--ring);
		color: var(--text);
		text-decoration: none;
		transition: box-shadow var(--duration-fast) var(--ease);
	}

	a.tile:hover {
		box-shadow:
			var(--ring),
			0 0 0 1px var(--border-strong);
	}

	a.tile:focus-visible {
		outline: none;
		box-shadow: var(--focus-ring);
	}

	.value {
		font-size: var(--text-2xl);
		font-weight: var(--weight-semibold);
		font-variant-numeric: tabular-nums;
		line-height: 1.1;
	}

	.label {
		overflow: hidden;
		color: var(--text-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	[data-tone='ok'] .value {
		color: var(--ok);
	}

	[data-tone='fail'] .value {
		color: var(--fail);
	}

	[data-tone='accent'] .value {
		color: var(--accent-text);
	}
</style>
