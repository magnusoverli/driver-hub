<script lang="ts" module>
	import type { IndicatorTone } from './indicator';

	export type StatusCell = {
		id: string;
		label: string;
		tone: IndicatorTone;
		state: string;
		/** A short fact under the state, such as the client and uptime. */
		sub?: string;
		/** When Hub last saw evidence for this cell. */
		at?: string;
		/** What Hub observed, in a sentence: on hover, and for screen readers. */
		explanation?: string;
	};
</script>

<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { clock } from '#lib/time/clock.svelte.js';
	import { formatRelative, formatTimestamp, isJustNow } from '#lib/time/format.js';
	import StateIndicator from './StateIndicator.svelte';

	/** A resource's live state at a glance: one cell per thing Hub observes about it. */
	let { cells }: { cells: StatusCell[] } = $props();
</script>

<ul class="strip" aria-label={m.status_label()} style:--cells={cells.length}>
	{#each cells as cell (cell.id)}
		{@const showCheck = cell.at && (cell.sub || !isJustNow(cell.at, clock.now))}
		<li class="cell" data-condition={cell.id} title={cell.explanation}>
			<span class="label">{cell.label}</span>
			<StateIndicator tone={cell.tone} label={cell.state} />
			<span class="sub">
				{#if cell.sub}<span>{cell.sub}</span>{/if}
				{#if showCheck && cell.at}
					<time datetime={cell.at} title={formatTimestamp(cell.at)}>
						{m.status_observed({ time: formatRelative(cell.at, clock.now) })}
					</time>
				{/if}
				<!-- Keeps cells the same height when there is nothing more to say. -->
				{#if !cell.sub && !showCheck}<span aria-hidden="true">&nbsp;</span>{/if}
			</span>
			{#if cell.explanation}<span class="visually-hidden">{cell.explanation}</span>{/if}
		</li>
	{/each}
</ul>

<style>
	.strip {
		display: grid;
		grid-template-columns: repeat(var(--cells), minmax(0, 1fr));
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.cell {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
		padding: var(--space-3) var(--space-4);
	}

	.cell + .cell {
		border-left: 1px solid var(--border);
	}

	.cell :global(.indicator) {
		white-space: normal;
	}

	.label {
		color: var(--text-3);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.sub {
		display: flex;
		flex-wrap: wrap;
		gap: 0 var(--space-2);
		overflow: hidden;
		color: var(--text-3);
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
	}

	@media (max-width: 48rem) {
		.strip {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}

		.cell:nth-child(odd) {
			border-left: 0;
		}

		.cell:nth-child(n + 3) {
			border-top: 1px solid var(--border);
		}
	}
</style>
