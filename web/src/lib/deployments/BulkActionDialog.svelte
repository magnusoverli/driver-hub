<script lang="ts">
	import { untrack } from 'svelte';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import { getApi } from '#lib/api/context.js';
	import { m } from '#lib/paraglide/messages.js';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Dialog from '#lib/ui/Dialog.svelte';
	import StateIndicator from '#lib/ui/StateIndicator.svelte';
	import type { IndicatorTone } from '#lib/ui/indicator.js';
	import Table from '#lib/ui/Table.svelte';
	import { bulkTargets, type BulkAction, type BulkTarget } from './bulk';
	import { actionProblem, applyAction, previewAction } from './lifecycle';
	import type { DeploymentSummary } from './queries';
	import { retainedVersionLabel } from '#lib/catalog/versions.js';
	import type { RetainedRelease } from '#lib/catalog/queries.js';
	import { deviceName, type UpdateHint } from './view';

	type Props = {
		open: boolean;
		action: BulkAction;
		/** The devices the operator selected; ineligible ones are listed but left alone. */
		rows: DeploymentSummary[];
		releases: RetainedRelease[];
		updates: ReadonlyMap<string, UpdateHint>;
		/** Called after changes were submitted, so the list can reload. */
		onApplied: () => void;
	};

	let { open = $bindable(false), action, rows, updates, releases, onApplied }: Props = $props();

	const api = getApi();

	type Status =
		| { kind: 'skipped'; reason: string }
		| { kind: 'planning' }
		| { kind: 'ready' }
		| { kind: 'blocked'; reason: string }
		| { kind: 'applying' }
		| { kind: 'submitted'; revision: number }
		| { kind: 'unchanged' }
		| { kind: 'failed'; reason: string };

	type Entry = BulkTarget & { status: Status };

	let entries = $state<Entry[]>([]);
	let phase = $state<'plan' | 'apply' | 'done'>('plan');
	// Only the answers to the latest round of plans are kept.
	let round = 0;

	$effect(() => {
		if (open) untrack(() => void plan());
	});

	async function plan() {
		const id = ++round;
		phase = 'plan';
		// Starting, stopping and restarting do not change what runs, so they need no plan; Nomad
		// still refuses a start it cannot place, which shows as that device's result.
		const planned = action === 'update';
		entries = bulkTargets(action, rows, updates).map((target) => ({
			...target,
			status: target.skip
				? { kind: 'skipped', reason: target.skip }
				: planned
					? { kind: 'planning' }
					: { kind: 'ready' }
		}));
		await Promise.all(
			entries.map(async (entry, index) => {
				if (entry.status.kind !== 'planning') return;
				try {
					const preview = await previewAction(api, action, entry.input);
					if (id !== round) return;
					entries[index].status =
						preview.requested === 'running' && !preview.schedulable
							? { kind: 'blocked', reason: m.preview_not_schedulable() }
							: { kind: 'ready' };
				} catch (error) {
					if (id !== round) return;
					entries[index].status = {
						kind: 'blocked',
						reason: actionProblem(error, 'preview').message
					};
				}
			})
		);
	}

	const ready = $derived(entries.filter((entry) => entry.status.kind === 'ready').length);
	const planning = $derived(entries.some((entry) => entry.status.kind === 'planning'));

	/** Applies the planned changes one device at a time, as an operator would. */
	async function apply() {
		phase = 'apply';
		for (const entry of entries) {
			if (entry.status.kind !== 'ready') continue;
			entry.status = { kind: 'applying' };
			try {
				const submission = await applyAction(api, action, entry.input);
				entry.status = submission.unchanged
					? { kind: 'unchanged' }
					: { kind: 'submitted', revision: submission.revision };
			} catch (error) {
				entry.status = { kind: 'failed', reason: actionProblem(error, 'apply').message };
			}
		}
		phase = 'done';
		onApplied();
	}

	const titles: Record<BulkAction, (input: { count: number }) => string> = {
		start: m.bulk_title_start,
		stop: m.bulk_title_stop,
		restart: m.bulk_title_restart,
		update: m.bulk_title_update
	};
	// Opened from one row's menu, the dialog is about that device.
	const singleTitles: Record<BulkAction, (input: { name: string }) => string> = {
		start: m.action_title_start,
		stop: m.action_title_stop,
		restart: m.action_title_restart,
		update: m.action_title_update
	};
	const applyLabels: Record<BulkAction, (input: { count: number }) => string> = {
		start: m.bulk_apply_start,
		stop: m.bulk_apply_stop,
		restart: m.bulk_apply_restart,
		update: m.bulk_apply_update
	};

	function statusView(status: Status): { tone: IndicatorTone; label: string; detail?: string } {
		switch (status.kind) {
			case 'skipped':
				return { tone: 'muted', label: m.bulk_status_skipped(), detail: status.reason };
			case 'planning':
				return { tone: 'progress', label: m.bulk_status_planning() };
			case 'ready':
				return { tone: 'ok', label: m.bulk_status_ready() };
			case 'blocked':
				return { tone: 'fail', label: m.bulk_status_blocked(), detail: status.reason };
			case 'applying':
				return { tone: 'progress', label: m.bulk_status_applying() };
			case 'submitted':
				return { tone: 'ok', label: m.bulk_status_submitted({ revision: status.revision }) };
			case 'unchanged':
				return { tone: 'neutral', label: m.bulk_status_unchanged() };
			case 'failed':
				return { tone: 'fail', label: m.bulk_status_failed(), detail: status.reason };
		}
	}
</script>

<Dialog
	bind:open
	title={rows.length === 1
		? singleTitles[action]({ name: deviceName(rows[0]) })
		: titles[action]({ count: rows.length })}
	description={action === 'update' ? m.bulk_description() : undefined}
	width={action === 'stop' ? 'fit' : 'lg'}
	dismissible={phase !== 'apply'}
>
	<div class="stack">
		<Table label={m.bulk_table_label()}>
			<thead>
				<tr>
					<th scope="col">{m.deployments_column_device()}</th>
					<th scope="col">{m.bulk_column_change()}</th>
					<th scope="col">
						{action === 'update' ? m.bulk_column_result() : m.bulk_column_outcome()}
					</th>
				</tr>
			</thead>
			<tbody>
				{#each entries as entry (entry.row.nodeId)}
					{@const view = statusView(entry.status)}
					<tr data-node-id={entry.row.nodeId}>
						<td class="device">{deviceName(entry.row)}</td>
						<td class="change mono">
							{#if entry.version && entry.version !== entry.row.version}
								{retainedVersionLabel(entry.row, releases)}
								<ArrowRight size={13} aria-hidden="true" />
								<span class="visually-hidden">{m.preview_changes_to()}</span>
								{retainedVersionLabel(
									{ driverId: entry.row.driverId, version: entry.version },
									releases
								)}
							{:else}
								{retainedVersionLabel(entry.row, releases)}
							{/if}
						</td>
						<td>
							<StateIndicator tone={view.tone} label={view.label} />
							{#if view.detail}<span class="detail">{view.detail}</span>{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</Table>
		{#if action === 'stop' && ready}
			<Callout tone="warn">{m.bulk_stop_warning()}</Callout>
		{/if}
	</div>

	{#snippet footer()}
		{#if phase === 'done'}
			<Button variant="primary" onclick={() => (open = false)}>{m.common_close()}</Button>
		{:else}
			<Button variant="ghost" disabled={phase === 'apply'} onclick={() => (open = false)}>
				{m.common_cancel()}
			</Button>
			<Button
				variant={action === 'stop' ? 'danger' : 'primary'}
				disabled={planning || ready === 0}
				busy={phase === 'apply'}
				onclick={apply}
			>
				{applyLabels[action]({ count: ready })}
			</Button>
		{/if}
	{/snippet}
</Dialog>

<style>
	.stack {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.stack :global(.table-scroll) {
		border-radius: var(--radius);
		box-shadow: var(--ring);
	}

	.device {
		font-weight: var(--weight-semibold);
	}

	td,
	th,
	td :global(.indicator) {
		overflow-wrap: anywhere;
		white-space: normal;
	}

	.change :global(svg) {
		vertical-align: -2px;
	}

	.detail {
		display: block;
		margin-top: var(--space-1);
		color: var(--text-3);
		font-size: var(--text-sm);
	}
</style>
