<script lang="ts">
	import type { IndicatorTone } from './indicator';

	type Props = {
		tone: IndicatorTone;
		label: string;
		/** A pill for the primary state of a row or page; plain text with a dot otherwise. */
		variant?: 'pill' | 'text';
		title?: string;
	};

	let { tone, label, variant = 'text', title }: Props = $props();
</script>

<!-- Colour is never the only signal: each tone has its own dot shape and always a label. -->
<span class="indicator" data-tone={tone} data-variant={variant} {title}>
	<span class="dot" aria-hidden="true"></span>
	<span class="label">{label}</span>
</span>

<style>
	.indicator {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		color: var(--text-2);
		font-weight: var(--weight-medium);
		white-space: nowrap;
	}

	[data-variant='pill'] {
		height: 1.5rem;
		padding: 0 var(--space-3) 0 var(--space-2);
		border-radius: var(--radius-pill);
		background: var(--sunken);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	.dot {
		flex: none;
		width: 0.5rem;
		height: 0.5rem;
		border-radius: 50%;
		background: var(--border-strong);
	}

	[data-tone='ok'] {
		color: var(--ok);
	}

	[data-tone='ok'] .dot {
		background: var(--ok);
	}

	[data-tone='ok'][data-variant='pill'] {
		background: var(--ok-soft);
	}

	/* Failure is a square, so it differs from success in shape as well as colour. */
	[data-tone='fail'] {
		color: var(--fail);
	}

	[data-tone='fail'] .dot {
		border-radius: 1px;
		background: var(--fail);
	}

	[data-tone='fail'][data-variant='pill'] {
		background: var(--fail-soft);
	}

	[data-tone='warn'] {
		color: var(--warn);
	}

	[data-tone='warn'] .dot {
		border: 1.5px dashed var(--warn);
		background: transparent;
	}

	[data-tone='warn'][data-variant='pill'] {
		background: var(--warn-soft);
	}

	/* In progress is a ring: on its way to the filled dot of a healthy state. */
	[data-tone='progress'] {
		color: var(--progress);
	}

	[data-tone='progress'] .dot {
		box-shadow: inset 0 0 0 1.5px var(--progress);
		background: transparent;
	}

	[data-tone='progress'][data-variant='pill'] {
		background: var(--progress-soft);
	}

	[data-tone='muted'] {
		color: var(--text-3);
	}

	[data-tone='muted'] .dot {
		background: transparent;
		box-shadow: inset 0 0 0 1.5px var(--border-strong);
	}
</style>
