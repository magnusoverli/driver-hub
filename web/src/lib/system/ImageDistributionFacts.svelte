<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import Badge from '#lib/ui/Badge.svelte';
	import Facts from '#lib/ui/Facts.svelte';
	import { imageDistributionSummary, imageStateLabel, imageStateTone } from './image-distribution';
	import type { ImageDistribution } from './queries';

	/** The image service on the Nomad clients: its state, coverage and any failing clients. */
	let { status }: { status: ImageDistribution } = $props();
</script>

<Facts>
	<dt>{m.images_state()}</dt>
	<dd>
		<Badge tone={imageStateTone(status.state)}>{imageStateLabel(status.state)}</Badge>
		<span class="detail">{imageDistributionSummary(status)}</span>
	</dd>
	{#if status.running}
		<dt>{m.images_clients()}</dt>
		<dd>{m.images_clients_value({ upToDate: status.upToDate, running: status.running })}</dd>
	{/if}
	{#if status.state !== 'not_configured'}
		<dt>{m.images_count()}</dt>
		<dd>{status.images}</dd>
	{/if}
	{#if status.source}
		<dt>{m.images_source()}</dt>
		<dd><code>{status.source}</code></dd>
	{/if}
</Facts>
{#if status.problems.length}
	<div class="problems">
		<p class="problems-title">{m.images_problems()}</p>
		<ul>
			{#each status.problems as problem, index (index)}
				<li>
					{m.images_problem({
						host: problem.host ?? m.images_problem_unknown_host(),
						event: problem.event ?? m.images_problem_no_event()
					})}
				</li>
			{/each}
		</ul>
	</div>
{/if}

<style>
	.detail {
		display: block;
		margin-top: var(--space-1);
		color: var(--text-2);
		font-size: var(--text-sm);
	}

	.problems {
		margin-top: var(--space-3);
	}

	.problems-title {
		font-weight: var(--weight-semibold);
	}

	.problems ul {
		margin: var(--space-1) 0 0;
		padding-left: var(--space-5);
		color: var(--text-2);
	}
</style>
