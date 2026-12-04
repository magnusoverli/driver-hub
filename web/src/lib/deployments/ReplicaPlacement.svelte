<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import Badge from '#lib/ui/Badge.svelte';
	import DetailSection from '#lib/ui/DetailSection.svelte';
	import type { Deployment } from './queries';
	import { detailStatusInput } from './status-path';

	let { deployment }: { deployment: Deployment } = $props();
	const active = $derived(detailStatusInput(deployment).allocation);
	const nodes = $derived(
		deployment.allocations.filter(
			(a) =>
				a.desired === 'run' &&
				(a.status === 'running' || a.status === 'pending') &&
				!deployment.retiringAllocations?.some((r) => r.id === a.id)
		)
	);
	const standby = $derived(nodes.filter((a) => deployment.standbyAllocationIds?.includes(a.id)));
	const unconfirmed = $derived(
		nodes.filter((a) => a.id !== active?.id && !deployment.standbyAllocationIds?.includes(a.id))
	);
</script>

<DetailSection title={m.replica_nodes_title()}>
	{#if deployment.requested === 'stopped'}
		<p class="note">{m.replica_nodes_stopped()}</p>
	{:else if deployment.runtimeState && deployment.runtimeState !== 'present'}
		<p class="note">{m.runtime_diagnostics_unavailable()}</p>
	{:else}
		{#if deployment.runningReplicas !== undefined}
			<p class="note">
				{m.replica_running_requested({
					running: deployment.runningReplicas,
					requested: deployment.replicaCount ?? 0
				})}
			</p>
		{/if}
		{#if deployment.communicationEvidence.reason === 'conflicting_active_reports'}
			<p>{m.replica_conflict()}</p>
		{/if}
		<div class="roles">
			<div class="role" class:confirmed={active}>
				<h3>{m.replica_active_node()}</h3>
				{#if active}
					<strong class="host">{active.host ?? m.hop_unknown_host()}</strong>
				{:else}
					<span class="note">{m.replica_active_unknown()}</span>
				{/if}
			</div>
			<div class="role">
				<h3>{m.replica_standby_nodes()}</h3>
				{#each standby as allocation (allocation.id)}
					<strong class="host">{allocation.host ?? m.hop_unknown_host()}</strong>
				{:else}
					<span class="note">{m.replica_standby_unknown()}</span>
				{/each}
				{#if active && deployment.readyStandbys !== undefined && deployment.replicaCount}
					<span>
						<Badge tone={deployment.readyStandbys >= deployment.replicaCount - 1 ? 'ok' : 'warn'}>
							{m.replica_ready_count({
								ready: deployment.readyStandbys,
								expected: deployment.replicaCount - 1
							})}
						</Badge>
					</span>
				{/if}
			</div>
		</div>
		{#if unconfirmed.length}
			<p class="note">
				{m.replica_role_unconfirmed()}: {unconfirmed
					.map((a) => a.host ?? m.hop_unknown_host())
					.join(', ')}
			</p>
		{/if}
		{#each deployment.retiringAllocations ?? [] as a (a.id)}
			<p class="note">{m.replica_retiring({ host: a.host ?? m.hop_unknown_host() })}</p>
		{/each}
	{/if}
</DetailSection>

<style>
	.roles {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
		gap: var(--space-3);
	}

	.role {
		display: grid;
		align-content: start;
		gap: var(--space-1);
		padding: var(--space-3);
		background: var(--sunken);
		border-radius: var(--radius-md);
	}

	.confirmed {
		background: var(--ok-soft);
	}

	h3,
	.note {
		font-size: var(--text-sm);
		color: var(--text-2);
	}

	.host {
		overflow-wrap: anywhere;
	}
</style>
