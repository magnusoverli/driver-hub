<script lang="ts">
	import { resolve } from '$app/paths';
	import { m } from '#lib/paraglide/messages.js';
	import { clock } from '#lib/time/clock.svelte.js';
	import { formatRelative, formatTimestamp } from '#lib/time/format.js';
	import StateIndicator from '#lib/ui/StateIndicator.svelte';
	import Table from '#lib/ui/Table.svelte';
	import { eventActionLabel, eventActor, eventResult } from './labels';
	import type { DeploymentEvent } from './queries';

	type Props = {
		events: DeploymentEvent[];
		/** Adds a device column, for lists across devices. */
		showDevice?: boolean;
		/** Current device names by node ID; an event keeps the name the device had then. */
		names?: ReadonlyMap<string, string>;
	};

	let { events, showDevice = false, names = new Map() }: Props = $props();
</script>

<Table label={m.events_table_label()}>
	<thead>
		<tr>
			<th scope="col">{m.events_column_time()}</th>
			{#if showDevice}<th scope="col">{m.events_column_device()}</th>{/if}
			<th scope="col">{m.events_column_action()}</th>
			<th scope="col">{m.events_column_actor()}</th>
			<th scope="col">{m.events_column_result()}</th>
		</tr>
	</thead>
	<tbody>
		{#each events as event (event.id)}
			{@const result = eventResult(event)}
			<tr>
				<td class="time">
					<time datetime={event.at} title={formatTimestamp(event.at)}>
						{formatRelative(event.at, clock.now)}
					</time>
				</td>
				{#if showDevice}
					<td>
						{#if event.action === 'delete'}
							<span>{event.label ?? event.nodeId.slice(0, 8)}</span>
						{:else}
							<a href={resolve('/(app)/devices/[nodeId]', { nodeId: event.nodeId })}>
								{names.get(event.nodeId) ?? event.label ?? event.nodeId.slice(0, 8)}
							</a>
						{/if}
					</td>
				{/if}
				<td>{eventActionLabel(event)}</td>
				<td>{eventActor(event.actor)}</td>
				<td data-column="result">
					<StateIndicator tone={result.tone} label={result.label} />
					{#if event.code}<code class="code">{event.code}</code>{/if}
					{#if result.detail}<span class="detail">{result.detail}</span>{/if}
				</td>
			</tr>
		{/each}
	</tbody>
</Table>

<style>
	.time {
		color: var(--text-2);
		font-size: var(--text-sm);
		white-space: nowrap;
	}

	.detail {
		display: block;
		color: var(--text-3);
		font-size: var(--text-sm);
	}

	.code {
		margin-left: var(--space-2);
		color: var(--text-3);
		font-size: var(--text-xs);
	}
</style>
