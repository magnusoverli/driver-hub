<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import { createQuery } from '@tanstack/svelte-query';
	import { resolve } from '$app/paths';
	import { getApi } from '#lib/api/context.js';
	import { errorMessage } from '#lib/api/messages.js';
	import { retainedQuery } from '#lib/catalog/queries.js';
	import { freshObservations } from '#lib/deployments/observations.svelte.js';
	import { deploymentsQuery, updatesQuery } from '#lib/deployments/queries.js';
	import {
		deviceName,
		deviceIssues,
		evidenceTab,
		filterQuery,
		matchesFilter,
		readerReason,
		runState,
		sortByName,
		topologyMembership,
		updateHints,
		type DeploymentFilter
	} from '#lib/deployments/view.js';
	import { clock } from '#lib/time/clock.svelte.js';
	import { formatRelative, formatTimestamp } from '#lib/time/format.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getSession } from '#lib/session/session.svelte.js';
	import {
		capabilitiesQuery,
		imageDistributionQuery,
		nomadConnectionQuery,
		nomadClientsQuery,
		videoIPathStatusQuery
	} from '#lib/system/queries.js';
	import { siteReadiness } from '#lib/system/readiness.js';
	import ReadinessList from '#lib/system/ReadinessList.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Card from '#lib/ui/Card.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import StatTile from '#lib/ui/StatTile.svelte';

	const ATTENTION_LIMIT = 5;

	const api = getApi();
	const session = getSession();
	const capabilities = createQuery(() => capabilitiesQuery(api));
	const nomad = createQuery(() => nomadConnectionQuery(api));
	const images = createQuery(() => imageDistributionQuery(api));
	const cluster = $derived(capabilities.data?.nomadConfigured === true);
	const deployments = createQuery(() => deploymentsQuery(api));
	const updates = createQuery(() => ({ ...updatesQuery(api), enabled: cluster }));
	const retained = createQuery(() => ({ ...retainedQuery(api), enabled: cluster }));
	const clients = createQuery(() => ({ ...nomadClientsQuery(api), enabled: cluster }));
	const vip = createQuery(() => ({
		...videoIPathStatusQuery(api, session.isAdmin),
		enabled: capabilities.data?.videoIPathConfigured === true
	}));

	const readRows = freshObservations(() => sortByName(deployments.data ?? []));
	const rows = $derived(readRows());
	const readerProblem = $derived(
		rows.find(
			(row) =>
				row.approval === 'unknown' &&
				[
					'authentication_failed',
					'insufficient_visibility',
					'timeout',
					'unsupported_version',
					'inventory_unavailable',
					'trust_unavailable',
					'invalid_response'
				].includes(row.approvalEvidence.reason)
		)?.approvalEvidence.reason
	);
	const environment = $derived(
		siteReadiness({
			capabilities: capabilities.data,
			nomad: nomad.data,
			nomadError: nomad.error,
			images: images.data,
			imagesError: images.error,
			clients: clients.data,
			clientsError: clients.error,
			videoipath: vip.data,
			videoipathError: vip.error,
			readerProblem: readerProblem && readerReason(readerProblem)
		}).map((item) => {
			const at =
				item.id === 'images' ? images.dataUpdatedAt : item.id === 'nomad' ? nomad.dataUpdatedAt : 0;
			return at ? { ...item, observedAt: new Date(at).toISOString() } : item;
		})
	);

	const hints = $derived(updateHints(rows, updates.data ?? [], retained.data ?? []));
	const count = (filter: DeploymentFilter) =>
		rows.filter((row) => matchesFilter(row, filter, hints)).length;
	const attention = $derived(
		rows
			.flatMap((row) => {
				const [issue, ...additional] = deviceIssues(row);
				return issue ? [{ row, issue, more: additional.length }] : [];
			})
			.sort((a, b) => a.issue.rank - b.issue.rank)
	);
	const outage = $derived(cluster && (!!nomad.error || nomad.data?.state === 'no_leader'));
	const visibleIssues = $derived(
		attention
			.filter(({ row, issue }) => !outage || row.runtimeState !== 'unknown' || issue.rank !== 2)
			.slice(0, ATTENTION_LIMIT)
	);
	const running = $derived(rows.filter((row) => runState(row) === 'running'));
	const added = $derived(rows.filter((row) => row.approval === 'verified'));
	const unplaced = $derived(added.filter((row) => topologyMembership(row) === false).length);
	const unknownPlacement = $derived(
		added.filter((row) => topologyMembership(row) === undefined).length
	);

	const devices = resolve('/(app)/devices');
	const tiles = $derived<
		{ filter: DeploymentFilter; label: string; tone?: 'ok' | 'fail' | 'accent' }[]
	>([
		{ filter: 'all', label: m.dashboard_tile_devices() },
		{ filter: 'running', label: m.devices_filter_running(), tone: 'ok' },
		{ filter: 'starting', label: m.state_starting() },
		{ filter: 'failed', label: m.state_failed(), tone: 'fail' },
		{ filter: 'stopped', label: m.devices_filter_stopped() },
		{ filter: 'unknown', label: m.state_unknown() },
		{
			filter: 'attention',
			label: m.devices_filter_attention(),
			tone: attention.length ? 'fail' : undefined
		},
		{ filter: 'updates', label: m.devices_filter_updates(), tone: 'accent' }
	]);
</script>

<PageHeader title={m.dashboard_title()}>
	{#snippet actions()}
		{#if session.isAdmin && cluster}
			<Button variant="primary" icon={Plus} href={resolve('/(app)/devices/new')}>
				{m.devices_add()}
			</Button>
		{/if}
	{/snippet}
	{#snippet meta()}
		{#if deployments.dataUpdatedAt}
			<time datetime={new Date(deployments.dataUpdatedAt).toISOString()}>
				{m.deployments_updated({
					time: formatRelative(new Date(deployments.dataUpdatedAt).toISOString(), clock.now)
				})}
			</time>
		{/if}
	{/snippet}
</PageHeader>

{#if deployments.error && !deployments.data}
	<Callout tone="fail" title={m.devices_error_title()} live>
		{errorMessage(deployments.error)}
	</Callout>
{:else if deployments.error}
	<Callout tone="warn" title={m.deployments_stale_title()} live>
		{m.deployments_stale_body({ detail: errorMessage(deployments.error) })}
	</Callout>
{/if}

<div class="tiles" aria-label={m.dashboard_tiles_label()} role="group">
	{#each tiles as tile (tile.filter)}
		<StatTile
			label={tile.label}
			value={deployments.data &&
			(tile.filter !== 'updates' ||
				(!updates.error && updates.data && !retained.error && retained.data))
				? count(tile.filter)
				: '—'}
			tone={tile.tone && count(tile.filter) > 0 ? tile.tone : 'neutral'}
			href={`${devices}${filterQuery('', tile.filter)}`}
		/>
	{/each}
</div>

{#if deployments.data && !deployments.error && rows.length}
	<div class="summary">
		<p>
			{m.dashboard_contact_summary({
				connected: running.filter((row) => row.deviceConnection?.state === 'connected').length,
				disconnected: running.filter((row) => row.deviceConnection?.state === 'disconnected')
					.length,
				unknown: running.filter((row) => row.deviceConnection?.state === 'unknown').length,
				unsupported: running.filter((row) => !row.deviceConnection).length
			})}
		</p>
		<p>
			{m.dashboard_integration_summary({
				added: added.length,
				missing: rows.filter((row) => row.approval === 'not-added').length,
				unknown: rows.filter((row) => row.approval === 'unknown').length
			})}
		</p>
		{#if added.length}
			<p>
				{m.dashboard_placement_summary({
					placed: added.length - unplaced - unknownPlacement,
					unplaced,
					unknown: unknownPlacement
				})}
			</p>
		{/if}
	</div>
{/if}
<div class="grid">
	<Card title={m.dashboard_attention_title()} flush>
		{#snippet actions()}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve()d path plus query -->
			<a class="more" href={`${devices}${filterQuery('', 'attention')}`}>
				{m.dashboard_all_affected({ count: deployments.data ? String(attention.length) : '—' })}
			</a>
		{/snippet}
		{#if outage}
			<p class="empty">{m.dashboard_outage()}</p>
		{/if}
		{#if !deployments.data && !deployments.error}
			<Loading label={m.devices_loading()} />
		{:else if visibleIssues.length}
			<ul class="issues">
				{#each visibleIssues as { row, issue, more } (row.nodeId)}
					{@const tab = evidenceTab(issue.evidence)}
					<li>
						<strong>
							{more ? m.attention_more({ reason: issue.reason, count: more }) : issue.reason}
						</strong>
						<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved device path plus detail tab -->
						<a
							href={`${resolve('/(app)/devices/[nodeId]', { nodeId: row.nodeId })}${tab === 'overview' ? '' : `?tab=${tab}`}`}
						>
							{deviceName(row)}
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
						<span>{issue.source}</span>
						{#if issue.at}<time datetime={issue.at} title={formatTimestamp(issue.at)}>
								{formatRelative(issue.at, clock.now)}
							</time>{/if}
					</li>
				{/each}
			</ul>
		{:else if !deployments.error && !outage}
			<p class="empty">
				{rows.length ? m.dashboard_attention_none() : m.devices_empty_title()}
			</p>
		{/if}
	</Card>

	<Card title={m.dashboard_environment_title()} flush>
		<ReadinessList items={environment} showSettings />
	</Card>
</div>

<style>
	.issues {
		list-style: none;
		padding: 0;
		margin: 0;
	}
	.issues li {
		display: grid;
		gap: var(--space-1);
		padding: var(--space-3) var(--space-4);
		overflow-wrap: anywhere;
	}
	.issues li + li {
		border-top: 1px solid var(--border);
	}
	.issues a {
		font-weight: var(--weight-semibold);
	}
	.issues time,
	.summary {
		color: var(--text-2);
		font-size: var(--text-sm);
	}
	.summary p {
		margin: 0;
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: var(--space-3);
	}

	/* Side by side only where the device table keeps its columns; stacked otherwise. */
	.grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-items: start;
		gap: var(--space-5);
	}

	@media (min-width: 100rem) {
		.grid {
			grid-template-columns: minmax(0, 2fr) minmax(22rem, 1fr);
		}
	}

	.empty {
		padding: var(--space-4);
		color: var(--text-2);
	}

	.more {
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	@media (max-width: 48rem) {
		.tiles {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
