<script lang="ts">
	import { DropdownMenu } from 'bits-ui';
	import CircleArrowUp from '@lucide/svelte/icons/circle-arrow-up';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Play from '@lucide/svelte/icons/play';
	import RotateCw from '@lucide/svelte/icons/rotate-cw';
	import Square from '@lucide/svelte/icons/square';
	import { resolve } from '$app/paths';
	import { m } from '#lib/paraglide/messages.js';
	import { clock } from '#lib/time/clock.svelte.js';
	import { formatAge, formatTimestamp } from '#lib/time/format.js';
	import Badge from '#lib/ui/Badge.svelte';
	import IconButton from '#lib/ui/IconButton.svelte';
	import StateIndicator from '#lib/ui/StateIndicator.svelte';
	import Table from '#lib/ui/Table.svelte';
	import type { BulkAction } from './bulk';
	import type { DeploymentSummary } from './queries';
	import { retainedVersionLabel, type ReleaseVersion } from '#lib/catalog/versions.js';
	import { checkTone, runTone } from './states';
	import {
		checkState,
		checkStateLabel,
		deviceName,
		deviceIssues,
		evidenceText,
		deviceContact,
		integrationStage,
		videoIPathConnectivity,
		runState,
		runStateLabel,
		runtimeIssue,
		shortId,
		type UpdateHint
	} from './view';

	type Props = {
		rows: DeploymentSummary[];
		releases: (ReleaseVersion & { driverId: string })[];
		updates: ReadonlyMap<string, UpdateHint>;
		/** Node IDs of the selected rows; selection is offered only with `onAction`. */
		selected?: string[];
		/** Runs a lifecycle action on the given devices. Omitted for viewers, who see no actions. */
		onAction?: (action: BulkAction, rows: DeploymentSummary[]) => void;
		/** The VideoIPath columns, left out when no status reader is configured. */
		showInventory?: boolean;
		/** Leaves out the client column, for a list beside other content. */
		compact?: boolean;
	};

	let {
		rows,
		releases,
		updates,
		selected = $bindable([]),
		onAction,
		showInventory = true,
		compact = false
	}: Props = $props();

	const selectable = $derived(onAction !== undefined);
	const allSelected = $derived(
		rows.length > 0 && rows.every((row) => selected.includes(row.nodeId))
	);
	const someSelected = $derived(!allSelected && rows.some((row) => selected.includes(row.nodeId)));

	function toggleAll() {
		const shown = new Set(rows.map((row) => row.nodeId));
		selected = allSelected
			? selected.filter((id) => !shown.has(id))
			: [...new Set([...selected, ...shown])];
	}

	function toggle(nodeId: string) {
		selected = selected.includes(nodeId)
			? selected.filter((id) => id !== nodeId)
			: [...selected, nodeId];
	}
</script>

<Table label={m.deployments_table_label()}>
	<thead>
		<tr>
			{#if selectable}
				<th scope="col" class="select">
					<input
						type="checkbox"
						aria-label={m.bulk_select_all()}
						checked={allSelected}
						indeterminate={someSelected}
						onchange={toggleAll}
					/>
				</th>
			{/if}
			<th scope="col">{m.deployments_column_device()}</th>
			<th scope="col">{m.deployments_column_driver()}</th>
			<th scope="col">{m.deployments_column_state()}</th>
			<th scope="col">{m.contact_title()}</th>
			<th scope="col">{m.deployments_column_control()}</th>
			{#if showInventory}
				<th scope="col">{m.integration_title()}</th>
				<th scope="col">{m.integration_connectivity_title()}</th>
			{/if}
			{#if !compact}<th scope="col">{m.deployments_column_client()}</th>{/if}
			{#if selectable}<th scope="col">
					<span class="visually-hidden">{m.common_actions()}</span>
				</th>{/if}
		</tr>
	</thead>
	<tbody>
		{#each rows as row (row.nodeId)}
			{@const update = updates.get(row.nodeId)}
			{@const run = runState(row)}
			{@const check = checkState(row)}
			{@const issues = deviceIssues(row)}
			{@const started = run === 'running' ? row.allocation?.startedAt : undefined}
			<tr
				data-row-link
				data-node-id={row.nodeId}
				data-selected={selected.includes(row.nodeId) || undefined}
			>
				{#if selectable}
					<td class="select above">
						<input
							type="checkbox"
							aria-label={m.bulk_select_row({ name: deviceName(row) })}
							checked={selected.includes(row.nodeId)}
							onchange={() => toggle(row.nodeId)}
						/>
					</td>
				{/if}
				<td>
					<div class="device">
						<a
							class={['row-link', 'name', { unnamed: row.label === null }]}
							href={resolve('/(app)/devices/[nodeId]', { nodeId: row.nodeId })}
						>
							{deviceName(row)}
						</a>
						{#if issues.length}
							<span class="issue-reason">
								{issues.length > 1
									? m.attention_more({ reason: issues[0].reason, count: issues.length - 1 })
									: issues[0].reason}
							</span>
						{/if}
						<span class="meta">
							<span class="mono" title={row.nodeId}>{shortId(row.nodeId)}</span>
							{#if row.namespace}
								<span>{m.nomad_namespace()}: <span class="mono">{row.namespace}</span></span>
							{/if}
							{#if row.requiresOriginalStopped}
								<Badge tone="warn">{m.deployments_badge_migration()}</Badge>
							{/if}
						</span>
					</div>
				</td>
				<td>
					<div class="driver">
						<span class="mono">{row.driverId}</span>
						<span class="version mono" title={row.version}>
							{retainedVersionLabel(row, releases)}
						</span>
						{#if update}
							<Badge tone={update.retained ? 'accent' : 'neutral'}>
								{update.retained
									? m.deployments_update_ready({ version: update.label ?? update.version })
									: m.deployments_update_published({ version: update.version })}
							</Badge>
						{/if}
					</div>
				</td>
				<td data-column="state">
					<StateIndicator
						variant="pill"
						tone={runtimeIssue(row) ? 'warn' : runTone[run]}
						label={runtimeIssue(row) ?? runStateLabel(run)}
					/>
					{#if row.runtimeState === 'present' && row.runningReplicas !== undefined && row.replicaCount !== undefined}
						<span class="meta">
							{m.replica_running_requested({
								running: row.runningReplicas,
								requested: row.replicaCount
							})}
						</span>
						{#if row.readyStandbys !== undefined}
							<span class="meta">{m.facts_ready_standbys()}: {row.readyStandbys}</span>
						{/if}
						{#if row.communicationEvidence.reason === 'conflicting_active_reports'}<span
								class="issue-reason"
							>
								{m.replica_conflict()}
							</span>{/if}
						{#each row.retiringAllocations ?? [] as a (a.id)}
							<span class="meta">
								{m.replica_retiring({ host: a.host ?? m.hop_unknown_host() })}
							</span>
						{/each}
					{/if}
				</td>
				<td data-column="device-connection">
					<StateIndicator {...deviceContact(row)} title={row.deviceConnection?.detail} />
				</td>
				<td data-column="control">
					{#if row.requested === 'stopped'}—{:else}<StateIndicator
							tone={checkTone[check]}
							label={checkStateLabel(check)}
							title={evidenceText(row.communicationEvidence)}
						/>{/if}
				</td>
				{#if showInventory}
					<td data-column="inventory">
						{row.requested === 'stopped' ? '—' : integrationStage(row)}
					</td>
					<td data-column="vip-connectivity">
						{#if row.requested === 'stopped'}—{:else}<StateIndicator
								{...videoIPathConnectivity(row)}
								title={m.inspect_evidence_scope()}
							/>{/if}
					</td>
				{/if}
				{#if !compact}
					<td>
						<div class="client">
							<span class="mono host">
								{#if row.replicaCount !== undefined && row.allocation}{m.replica_active()}:
								{/if}{row.allocation?.host ?? '—'}
							</span>
							{#if started}
								<time class="uptime" datetime={started} title={formatTimestamp(started)}>
									{m.conditions_up({ age: formatAge(started, clock.now) })}
								</time>
							{/if}
						</div>
					</td>
				{/if}
				{#if selectable}
					<td class="row-actions above">
						{#if !runtimeIssue(row)}
							<DropdownMenu.Root>
								<DropdownMenu.Trigger>
									{#snippet child({ props })}
										<IconButton
											{...props}
											size="sm"
											icon={Ellipsis}
											label={m.deployments_row_actions({ name: deviceName(row) })}
										/>
									{/snippet}
								</DropdownMenu.Trigger>
								<DropdownMenu.Portal>
									<DropdownMenu.Content class="menu-content" align="end" sideOffset={4}>
										{#if row.requested === 'stopped' && !row.requiresOriginalStopped}
											<DropdownMenu.Item
												class="menu-item"
												onSelect={() => onAction?.('start', [row])}
											>
												<Play size={15} aria-hidden="true" />
												{m.action_start()}
											</DropdownMenu.Item>
										{/if}
										{#if row.requested === 'running'}
											<DropdownMenu.Item
												class="menu-item"
												onSelect={() => onAction?.('restart', [row])}
											>
												<RotateCw size={15} aria-hidden="true" />
												{m.action_restart()}
											</DropdownMenu.Item>
											<DropdownMenu.Item
												class="menu-item"
												onSelect={() => onAction?.('stop', [row])}
											>
												<Square size={15} aria-hidden="true" />
												{m.action_stop()}
											</DropdownMenu.Item>
										{/if}
										{#if update?.retained}
											<DropdownMenu.Item
												class="menu-item"
												onSelect={() => onAction?.('update', [row])}
											>
												<CircleArrowUp size={15} aria-hidden="true" />
												{m.device_update_to({ version: update.label ?? update.version })}
											</DropdownMenu.Item>
										{:else if update}
											<!-- Not downloaded yet: the device's update dialog downloads it first. -->
											<DropdownMenu.Item class="menu-item">
												{#snippet child({ props })}
													<!-- eslint-disable svelte/no-navigation-without-resolve -- resolve()d path plus query -->
													<a
														{...props}
														href={`${resolve('/(app)/devices/[nodeId]', { nodeId: row.nodeId })}?action=update`}
													>
														<CircleArrowUp size={15} aria-hidden="true" />
														{m.device_update_to_download({ version: update.version })}
													</a>
													<!-- eslint-enable svelte/no-navigation-without-resolve -->
												{/snippet}
											</DropdownMenu.Item>
										{/if}
										<DropdownMenu.Item class="menu-item">
											{#snippet child({ props })}
												<a
													{...props}
													href={resolve('/(app)/devices/[nodeId]', { nodeId: row.nodeId })}
												>
													{m.deployments_open_device()}
												</a>
											{/snippet}
										</DropdownMenu.Item>
									</DropdownMenu.Content>
								</DropdownMenu.Portal>
							</DropdownMenu.Root>
						{/if}
					</td>
				{/if}
			</tr>
		{/each}
	</tbody>
</Table>

<style>
	.device,
	.driver {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
	}

	.name {
		color: var(--text);
		font-weight: var(--weight-semibold);
		text-decoration: none;
		white-space: nowrap;
	}

	.name:hover {
		text-decoration: underline;
	}

	.issue-reason {
		max-width: 34ch;
		white-space: normal;
		overflow-wrap: anywhere;
		font-size: var(--text-sm);
		color: var(--text-2);
	}

	.unnamed {
		color: var(--text-2);
		font-style: italic;
	}

	.meta {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		color: var(--text-3);
		font-size: var(--text-sm);
	}

	.host {
		color: var(--text-2);
		font-size: var(--text-sm);
		white-space: nowrap;
	}

	.client {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
	}

	.version {
		color: var(--text-2);
		max-width: 28ch;
		overflow-wrap: anywhere;
	}

	.uptime {
		color: var(--text-3);
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}

	/* Dense rows: this is a list to scan, not to read. */
	tbody td {
		padding-top: var(--space-2);
		padding-bottom: var(--space-2);
	}

	/* Narrower than the shared table padding, so every column fits a laptop screen. */
	thead tr > th[scope],
	tbody tr[data-node-id] > td {
		padding-right: var(--space-3);
		padding-left: var(--space-3);
	}

	thead tr > th[scope] {
		white-space: normal;
	}

	.select {
		width: 1px;
		padding-right: 0;
	}

	.select input {
		width: 1rem;
		height: 1rem;
		accent-color: var(--accent);
		cursor: pointer;
	}

	.row-actions {
		width: 1px;
		padding-left: 0;
		text-align: right;
	}

	/* Controls in a row stay clickable above the link that covers the row. */
	.above {
		position: relative;
		z-index: 1;
	}

	tr[data-selected] {
		background: var(--accent-soft);
	}
</style>
