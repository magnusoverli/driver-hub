<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import Badge from '#lib/ui/Badge.svelte';
	import Table from '#lib/ui/Table.svelte';
	import type { Allocation } from './queries';
	import { shortId } from './view';
	import DriverLogs from './DriverLogs.svelte';
	import { formatTimestamp } from '#lib/time/format.js';

	const failedStates = new Set(['failed', 'lost']);

	let {
		allocations,
		currentId,
		standbyIds,
		logsFor
	}: { allocations: Allocation[]; currentId?: string; standbyIds?: string[]; logsFor?: string } =
		$props();
	// Newest job version first, as operators read history.
	const ordered = $derived(
		[...allocations].sort((a, b) => (b.jobVersion ?? 0) - (a.jobVersion ?? 0))
	);
</script>

<Table label={m.allocations_table_label()}>
	<thead>
		<tr>
			<th scope="col">{m.allocations_column_id()}</th>
			<th scope="col">{m.allocations_column_client()}</th>
			<th scope="col">{m.allocations_column_desired()}</th>
			<th scope="col">{m.allocations_column_status()}</th>
			<th scope="col">{m.allocations_column_restarts()}</th>
			<th scope="col">{m.allocations_column_job_version()}</th>
		</tr>
	</thead>
	<tbody>
		{#each ordered as allocation (allocation.id)}
			<tr>
				<td>
					<span class="id">
						<code title={allocation.id}>{shortId(allocation.id)}</code>
						{#if logsFor}
							<DriverLogs nodeId={logsFor} allocationId={allocation.id} />
						{/if}
						{#if allocation.logsUrl}
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external operator-configured Nomad UI -->
							<a href={allocation.logsUrl} rel="noreferrer" target="_blank">
								{m.allocations_nomad_logs()}
							</a>
						{/if}
						{#if allocation.id === currentId}<Badge tone="accent">
								{standbyIds ? m.replica_active() : m.allocations_current()}
							</Badge>{:else if standbyIds?.includes(allocation.id)}
							<Badge>{m.replica_passive()}</Badge>
						{/if}
					</span>
				</td>
				<td><span class="mono">{allocation.host ?? '—'}</span></td>
				<td>{allocation.desired}</td>
				<td>
					{allocation.status}
					{#if allocation.lastEvent}<span class="secondary">{allocation.lastEvent}</span>{/if}
					{#if allocation.taskState && allocation.taskState !== allocation.status}
						<span class="secondary">
							{m.allocations_task_state({ state: allocation.taskState })}
						</span>
					{/if}
				</td>
				<td class="number">{allocation.restarts ?? '—'}</td>
				<td class="number">{allocation.jobVersion ?? '—'}</td>
			</tr>
			{#if allocation.events?.length}
				<tr class="events-row">
					<td colspan="6">
						<details open={allocation === ordered[0] && failedStates.has(allocation.status)}>
							<summary>
								{m.allocations_task_events({ count: allocation.events.length })}
								{#if allocation.description}<span class="secondary-inline">
										· {allocation.description}
									</span>{/if}
							</summary>
							<ol class="events">
								{#each [...allocation.events].reverse() as event, index (index)}
									<li data-fails={event.failsTask || undefined}>
										<time datetime={event.time}>
											{event.time ? formatTimestamp(event.time) : ''}
										</time>
										<span class="type">{event.type}</span>
										<span class="message">
											{event.message ?? ''}
											{#if event.exitCode !== undefined}
												({m.allocations_exit_code({ code: event.exitCode })})
											{/if}
										</span>
									</li>
								{/each}
							</ol>
						</details>
					</td>
				</tr>
			{/if}
		{/each}
	</tbody>
</Table>

<style>
	.id {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}

	.secondary {
		display: block;
		color: var(--text-3);
		font-size: var(--text-sm);
	}

	/* The events belong to the allocation above: no divider between them. */
	tr:has(+ .events-row) td {
		border-bottom: 0;
	}

	.events-row td {
		padding-top: 0;
	}

	summary {
		color: var(--text-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}

	.secondary-inline {
		color: var(--text-3);
		font-weight: var(--weight-regular);
	}

	.events {
		display: grid;
		grid-template-columns: max-content max-content minmax(0, 1fr);
		gap: var(--space-1) var(--space-4);
		margin: var(--space-2) 0 0;
		padding: 0;
		list-style: none;
		font-size: var(--text-sm);
	}

	.events li {
		display: contents;
	}

	.events time {
		color: var(--text-3);
		white-space: nowrap;
	}

	.type {
		font-weight: var(--weight-semibold);
		white-space: nowrap;
	}

	.message {
		color: var(--text-2);
		overflow-wrap: anywhere;
	}

	[data-fails] .type,
	[data-fails] .message {
		color: var(--fail);
	}

	.number {
		font-variant-numeric: tabular-nums;
	}
</style>
