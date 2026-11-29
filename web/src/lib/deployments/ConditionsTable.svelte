<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { clock } from '#lib/time/clock.svelte.js';
	import { formatAge, formatRelative, formatTimestamp } from '#lib/time/format.js';
	import StateIndicator from '#lib/ui/StateIndicator.svelte';
	import type { IndicatorTone } from '#lib/ui/indicator.js';
	import Table from '#lib/ui/Table.svelte';
	import type { CommunicationEvidence } from './queries';
	import { failureReason, failureText } from './failure';
	import { checkTone, inventoryTone, runTone } from './states';
	import type { StatusInput } from './status-path';
	import {
		checkState,
		checkStateLabel,
		hopExplanations,
		inventoryState,
		inventoryStateLabel,
		runState,
		runStateLabel
	} from './view';

	type Props = { input: StatusInput & { communicationEvidence: CommunicationEvidence } };

	let { input }: Props = $props();

	type Row = {
		id: string;
		label: string;
		tone: IndicatorTone;
		state: string;
		/** When Hub last saw evidence for this row, or when the allocation started. */
		at?: string;
		atKind?: 'observed' | 'since';
		detail: string;
	};

	const rows = $derived.by((): Row[] => {
		const explanations = hopExplanations(input);
		// Why it failed, when Nomad says: only for a failed or restarting driver.
		const reason =
			runState(input) === 'failed' || (input.allocation?.restarts ?? 0) > 0
				? failureReason(input.allocation)
				: null;
		const run = runState(input);
		const check = checkState(input);
		const inventory = inventoryState(input);
		const desired = input.requested;
		return [
			{
				id: 'desired',
				label: m.conditions_desired(),
				tone: desired === 'running' ? 'ok' : desired === 'stopped' ? 'muted' : 'warn',
				state:
					desired === 'running'
						? m.conditions_desired_running()
						: desired === 'stopped'
							? m.conditions_desired_stopped()
							: m.state_unknown(),
				detail: explanations.requested
			},
			{
				id: 'allocation',
				label: m.conditions_allocation(),
				tone: runTone[run],
				state: runStateLabel(run),
				at: run === 'running' ? input.allocation?.startedAt : undefined,
				atKind: 'since',
				detail: reason
					? `${explanations.allocation} ${failureText(reason)}`
					: explanations.allocation
			},
			{
				id: 'control',
				label: m.conditions_control(),
				tone: checkTone[check],
				state: check === 'inactive' ? m.check_not_running() : checkStateLabel(check),
				at: input.communicationEvidence.observedAt,
				atKind: 'observed',
				detail: explanations.control
			},
			{
				id: 'inventory',
				label: m.conditions_inventory(),
				tone: inventoryTone[inventory],
				state: inventoryStateLabel(inventory),
				at: input.approvalEvidence?.observedAt,
				atKind: 'observed',
				detail: explanations.approval
			}
		];
	});
</script>

<Table label={m.conditions_table_label()}>
	<thead>
		<tr>
			<th scope="col">{m.conditions_column_condition()}</th>
			<th scope="col">{m.conditions_column_state()}</th>
			<th scope="col">{m.conditions_column_time()}</th>
			<th scope="col">{m.conditions_column_detail()}</th>
		</tr>
	</thead>
	<tbody>
		{#each rows as row (row.id)}
			<tr data-condition={row.id}>
				<th scope="row" class="name">{row.label}</th>
				<td><StateIndicator tone={row.tone} label={row.state} /></td>
				<td class="time">
					{#if row.at}
						<time datetime={row.at} title={formatTimestamp(row.at)}>
							{row.atKind === 'since'
								? m.conditions_up({ age: formatAge(row.at, clock.now) })
								: formatRelative(row.at, clock.now)}
						</time>
					{:else}
						<span class="none">—</span>
					{/if}
				</td>
				<td class="detail">{row.detail}</td>
			</tr>
		{/each}
	</tbody>
</Table>

<style>
	/* Row headers look like the cells beside them. */
	tbody tr:last-child .name {
		border-bottom: 0;
	}

	.name {
		padding: var(--space-3) var(--space-4);
		color: var(--text);
		font-size: var(--text-md);
		font-weight: var(--weight-semibold);
		white-space: nowrap;
	}

	.time {
		color: var(--text-2);
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}

	.none {
		color: var(--text-3);
	}

	.detail {
		min-width: 16rem;
		color: var(--text-2);
		font-size: var(--text-sm);
	}
</style>
