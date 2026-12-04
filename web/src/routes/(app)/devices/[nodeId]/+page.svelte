<script lang="ts">
	import { releaseVersionLabel } from '#lib/catalog/versions.js';
	import { DropdownMenu } from 'bits-ui';
	import CircleArrowUp from '@lucide/svelte/icons/circle-arrow-up';
	import Copy from '@lucide/svelte/icons/copy';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Play from '@lucide/svelte/icons/play';
	import RotateCw from '@lucide/svelte/icons/rotate-cw';
	import SearchX from '@lucide/svelte/icons/search-x';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
	import Square from '@lucide/svelte/icons/square';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { getApi } from '#lib/api/context.js';
	import { unwrap } from '#lib/api/client.js';
	import { isApiError } from '#lib/api/errors.js';
	import { retainedQuery } from '#lib/catalog/queries.js';
	import AllocationsTable from '#lib/deployments/AllocationsTable.svelte';
	import ReplicaPlacement from '#lib/deployments/ReplicaPlacement.svelte';
	import DeleteDeploymentDialog from '#lib/deployments/DeleteDeploymentDialog.svelte';
	import DeviceSecret from '#lib/deployments/DeviceSecret.svelte';
	import { errorMessage } from '#lib/api/messages.js';
	import DeviceFacts from '#lib/deployments/DeviceFacts.svelte';
	import EvaluationsTable from '#lib/deployments/EvaluationsTable.svelte';
	import HistoryTable from '#lib/deployments/HistoryTable.svelte';
	import type { AppliedChange, Deletion, LifecycleAction } from '#lib/deployments/lifecycle.js';
	import LifecycleDialog from '#lib/deployments/LifecycleDialog.svelte';
	import {
		deploymentKeys,
		deploymentQuery,
		evaluationsQuery,
		historyQuery,
		updatesQuery
	} from '#lib/deployments/queries.js';
	import RenameDialog from '#lib/deployments/RenameDialog.svelte';
	import ConfigurationList from '#lib/deployments/ConfigurationList.svelte';
	import StatusStrip from '#lib/deployments/StatusStrip.svelte';
	import { runTone } from '#lib/deployments/states.js';
	import EventsTable from '#lib/events/EventsTable.svelte';
	import { eventKeys, eventsQuery } from '#lib/events/queries.js';
	import StateIndicator from '#lib/ui/StateIndicator.svelte';
	import { secretReferences } from '#lib/deployments/configuration-form.js';
	import { formatTimestamp } from '#lib/time/format.js';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import { detailStatusInput } from '#lib/deployments/status-path.js';
	import { freshObservations } from '#lib/deployments/observations.svelte.js';
	import {
		preferredUpdate,
		condition,
		deviceIssues,
		evidenceTab,
		deviceName,
		evidenceText,
		integrationStage,
		runState,
		runStateLabel,
		runtimeIssue,
		shortId,
		topologySyncIssue,
		updateTargets,
		videoIPathConnectivity,
		type Condition,
		type IssueEvidence
	} from '#lib/deployments/view.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getSession } from '#lib/session/session.svelte.js';
	import { readerReason } from '#lib/system/reader.js';
	import ReaderSources from '#lib/system/ReaderSources.svelte';
	import { toast } from 'svelte-sonner';
	import { siteKeys } from '#lib/site/settings.js';
	import { imageDistributionSummary } from '#lib/system/image-distribution.js';
	import { imageDistributionQuery } from '#lib/system/queries.js';
	import Badge from '#lib/ui/Badge.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Card from '#lib/ui/Card.svelte';
	import CopyButton from '#lib/ui/CopyButton.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import Facts from '#lib/ui/Facts.svelte';
	import HelpTip from '#lib/ui/HelpTip.svelte';
	import IconButton from '#lib/ui/IconButton.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import BackLink from '#lib/ui/BackLink.svelte';
	import DetailSection from '#lib/ui/DetailSection.svelte';
	import DetailTabs from '#lib/ui/DetailTabs.svelte';

	const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

	const api = getApi();
	const session = getSession();
	const queryClient = useQueryClient();

	const nodeId = $derived(page.params.nodeId ?? '');
	const validId = $derived(UUID.test(nodeId));
	const detail = createQuery(() => ({ ...deploymentQuery(api, nodeId), enabled: validId }));
	const loaded = $derived(validId && detail.data !== undefined);
	const readRows = freshObservations(() => (detail.data ? [detail.data] : []));
	const deployment = $derived(readRows()[0]);
	const vip = $derived(deployment?.approvalEvidence?.device);
	const displayStatus = (value: unknown) =>
		value == null
			? m.state_unknown()
			: typeof value === 'string'
				? value
				: JSON.stringify(value, null, 2);
	const issue = $derived(deployment && runtimeIssue(deployment));
	const status = $derived(deployment && { ...deployment, ...detailStatusInput(deployment) });
	const attention = $derived(status ? deviceIssues(status) : []);
	let repairing = $state(false);
	async function recreate() {
		const deviceRevision = detail.data?.deviceRevision;
		if (deviceRevision === undefined || repairing) return;
		repairing = true;
		try {
			await unwrap(
				api.POST('/deployments/{nodeId}/recreate', {
					params: { path: { nodeId } },
					body: { deviceRevision }
				})
			);
			await refresh();
		} catch (error) {
			toast.error(errorMessage(error), { important: true });
		} finally {
			repairing = false;
		}
	}
	// The open tab, kept in the address by the tabs, so a link can point at a device's events.
	let tab = $state<string>();
	const evidenceLabels = {
		status: m.status_label,
		videoipath: m.vip_device_status,
		allocations: m.device_failure_events,
		evaluations: m.deployment_tab_evaluations,
		events: m.device_tab_events
	};
	async function showEvidence(evidence: IssueEvidence) {
		tab = evidenceTab(evidence);
		await tick();
		const target =
			tab === 'overview'
				? document.getElementById(`device-${evidence}`)
				: document.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]');
		target?.focus();
		target?.scrollIntoView({ block: 'nearest' });
	}
	const events = createQuery(() => ({
		...eventsQuery(api, nodeId),
		enabled: loaded && tab === 'events'
	}));
	const history = createQuery(() => ({
		...historyQuery(api, nodeId),
		enabled: loaded && !issue && (tab === 'versions' || detail.data?.requested === 'stopped'),
		refetchInterval: tab === 'versions' ? 30_000 : false
	}));
	const evaluations = createQuery(() => ({
		...evaluationsQuery(api, nodeId),
		enabled: loaded && !issue && tab === 'evaluations'
	}));
	const rollout = createQuery(() => ({
		queryKey: [...deploymentKeys.device(nodeId), 'rollout', detail.data?.revision],
		queryFn: async () =>
			(await unwrap(api.GET('/deployments/{nodeId}/rollout', { params: { path: { nodeId } } })))
				.rollout,
		enabled: loaded && !issue && tab === 'evaluations',
		refetchInterval: 30_000
	}));
	const retained = createQuery(() => ({ ...retainedQuery(api), enabled: loaded }));
	const updates = createQuery(() => ({ ...updatesQuery(api), enabled: loaded }));

	const notFound = $derived(!validId || (isApiError(detail.error) && detail.error.status === 404));
	const targets = $derived(deployment ? updateTargets(deployment, retained.data ?? []) : []);
	const driverReleases = $derived(
		(retained.data ?? []).filter((r) => r.driverId === deployment?.driverId)
	);
	function labelVersion(version: string) {
		const release = driverReleases.find((r) => r.version === version);
		return release ? releaseVersionLabel(release, driverReleases) : version;
	}
	// A newer upstream version worth mentioning only while it still has to be downloaded.
	const published = $derived.by(() => {
		const version = updates.data?.find((update) => update.nodeId === nodeId)?.availableVersion;
		return version && !targets.some((target) => target.version === version) ? version : undefined;
	});

	// Staged but never asked to run: the operator still has to provide secrets and start it.
	const neverStarted = $derived(
		deployment?.requested === 'stopped' &&
			history.data !== undefined &&
			history.data.every((entry) => entry.requested === 'stopped')
	);
	const secrets = $derived(deployment ? [...new Set(secretReferences(deployment.settings))] : []);
	// Tasks Hub cannot do or check for the operator, shown until the driver first runs.
	const beforeStart = $derived(
		deployment?.requested === 'stopped' &&
			(neverStarted || deployment.requiresOriginalStopped) &&
			(secrets.length > 0 || deployment.requiresOriginalStopped)
	);
	const images = createQuery(() => ({ ...imageDistributionQuery(api), enabled: loaded }));

	let action = $state<LifecycleAction>('start');
	let configure = $state(false);
	let actionOpen = $state(false);
	let renameOpen = $state(false);
	let deleteOpen = $state(false);

	/** Update only: the version the dialog plans directly, without its version list. */
	let fixedVersion = $state<string | undefined>();

	function openAction(
		next: LifecycleAction,
		options: { configure?: boolean; version?: string } = {}
	) {
		if (issue) return;
		action = next;
		configure = options.configure ?? false;
		fixedVersion = options.version;
		actionOpen = true;
	}

	/** The newest downloaded version the device can move to, offered as the main update action. */
	const newer = $derived(targets.find((target) => target.newer));
	/**
	 * The version the header offers to update to: a newer published one that still has to be
	 * downloaded (the dialog downloads it), or else the newest downloaded one.
	 */
	const offered = $derived(preferredUpdate(newer, published));
	// Links such as the device list's "Update to…" open the update dialog right away.
	let requestedAction = new URL(location.href).searchParams.get('action');
	$effect(() => {
		if (requestedAction === 'update' && deployment && retained.data && !updates.isPending) {
			requestedAction = null;
			openAction('update', { version: offered });
		}
	});
	const current = $derived<Condition>(status ? condition(status) : 'unavailable');
	// A site problem shows here only when it can be why this driver does not run.
	const imageProblem = $derived(
		(current === 'starting' || current === 'allocation-failed') &&
			images.data !== undefined &&
			images.data.state !== 'ready'
	);
	const run = $derived(status ? runState(status) : 'unknown');
	/** A one-line hint only where something needs looking at. */
	const problemHint: Partial<Record<Condition, () => string>> = {
		unavailable: m.device_next_unavailable,
		'allocation-failed': m.device_next_allocation_failed,
		'check-failed': m.device_next_check_failed
	};
	const hint = $derived(problemHint[current]);
	const latest = $derived(status?.allocation ?? null);
	const failing = $derived(attention.some((item) => item.evidence === 'allocations'));
	/** The one problem the page leads with, most fundamental first. */
	const banner = $derived(
		issue
			? 'issue'
			: failing
				? 'failure'
				: hint
					? 'hint'
					: imageProblem
						? 'image'
						: beforeStart
							? 'before-start'
							: null
	);

	function refresh() {
		void queryClient.invalidateQueries({ queryKey: deploymentKeys.list() });
		void queryClient.invalidateQueries({ queryKey: eventKeys.all });
		return queryClient.invalidateQueries({ queryKey: deploymentKeys.device(nodeId) });
	}

	function applied({ action, submission, version }: AppliedChange) {
		const revision = submission.revision;
		const titles: Record<LifecycleAction, () => string> = {
			start: () => m.notice_started({ revision }),
			stop: () => m.notice_stopped({ revision }),
			restart: () => m.notice_restarted({ revision }),
			update: () => m.notice_updated({ version: labelVersion(version), revision }),
			rollback: () => m.notice_rolled_back({ version: labelVersion(version), revision })
		};
		const title = configure ? m.notice_configured({ revision }) : titles[action]();
		toast.info(submission.unchanged ? m.notice_unchanged_title() : title, {
			description: submission.unchanged ? m.notice_unchanged_body() : m.notice_accepted_body()
		});
		void refresh();
	}

	function renamed() {
		void refresh();
	}

	async function deleted({ registrationVariable }: Deletion) {
		const name = deployment ? deviceName(deployment) : nodeId;
		if (registrationVariable === 'failed') {
			toast.warning(m.delete_done({ name }), {
				description: m.delete_done_variable_failed({
					variable: `nomad/jobs/driverhub-${nodeId}/device/driver`
				})
			});
		} else {
			toast.info(m.delete_done({ name }), {
				description: m.delete_done_body({ variable: `nomad/jobs/driverhub-${nodeId}` })
			});
		}
		queryClient.removeQueries({ queryKey: deploymentKeys.device(nodeId) });
		void queryClient.invalidateQueries({ queryKey: deploymentKeys.list() });
		void queryClient.invalidateQueries({ queryKey: siteKeys.all });
		await goto(resolve('/(app)/devices'));
	}

	const admin = $derived(session.isAdmin);
	/** Add device, prefilled with this device's driver, version and configuration. */
	const duplicateHref = $derived(
		deployment
			? `${resolve('/(app)/devices/new')}?driver=${encodeURIComponent(deployment.driverId)}&version=${encodeURIComponent(deployment.version)}&from=${deployment.nodeId}`
			: resolve('/(app)/devices/new')
	);
</script>

<BackLink href={resolve('/(app)/devices')} label={m.nav_devices()} />

{#if notFound}
	<PageHeader title={m.deployment_not_found_title()} />
	<Card>
		<EmptyState icon={SearchX} title={m.deployment_not_found_title()}>
			<p>{m.deployment_not_found_body({ nodeId })}</p>
			{#snippet actions()}
				<Button href={resolve('/(app)/devices')}>{m.deployment_back_to_list()}</Button>
			{/snippet}
		</EmptyState>
	</Card>
{:else if !deployment}
	<PageHeader title={m.deployment_title()} />
	{#if detail.error}
		<Callout tone="fail" title={m.deployment_error_title()} live>{detail.error.message}</Callout>
		<div>
			<Button onclick={() => detail.refetch()} busy={detail.isFetching}>{m.common_retry()}</Button>
		</div>
	{:else}
		<Card><Loading label={m.deployment_loading()} /></Card>
	{/if}
{:else}
	<PageHeader title={deviceName(deployment)}>
		{#snippet titleAction()}
			{#if admin}
				<IconButton
					size="sm"
					icon={Pencil}
					label={deployment.label ? m.action_rename() : m.action_name()}
					onclick={() => (renameOpen = true)}
				/>
			{/if}
		{/snippet}
		{#snippet meta()}
			<span data-testid="device-state">
				<StateIndicator
					variant="pill"
					tone={issue ? 'warn' : neverStarted ? 'muted' : runTone[run]}
					label={issue ?? (neverStarted ? m.state_never_started() : runStateLabel(run))}
				/>
			</span>
			<span class="mono">{deployment.driverId} {labelVersion(deployment.version)}</span>
			<span class="mono" title={deployment.nodeId}>{shortId(deployment.nodeId)}</span>
			{#if deployment.requiresOriginalStopped}
				<Badge tone="warn">{m.deployments_badge_migration()}</Badge>
			{/if}
		{/snippet}
		{#snippet actions()}
			{#if admin}
				{#if !issue && offered}
					<Button icon={CircleArrowUp} onclick={() => openAction('update', { version: offered })}>
						{m.device_update_to({ version: labelVersion(offered) })}
					</Button>
				{/if}
				{#if issue}
					{#if deployment.runtimeState === 'missing' && !deployment.pendingDeletion}
						<Button onclick={recreate} busy={repairing}>{m.runtime_recreate()}</Button>
					{/if}
				{:else if deployment.requested === 'stopped'}
					<Button variant="primary" icon={Play} onclick={() => openAction('start')}>
						{m.action_start()}
					</Button>
				{:else}
					<Button icon={RotateCw} onclick={() => openAction('restart')}>
						{m.action_restart()}
					</Button>
					<Button icon={Square} onclick={() => openAction('stop')}>{m.action_stop()}</Button>
				{/if}
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<IconButton {...props} icon={Ellipsis} label={m.deployment_more_actions()} />
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Portal>
						<DropdownMenu.Content class="menu-content" align="end" sideOffset={6}>
							{#if !issue}
								<DropdownMenu.Item
									class="menu-item"
									onSelect={() => openAction('update', { configure: true })}
								>
									<SlidersHorizontal size={15} aria-hidden="true" />
									{m.configure_action()}
								</DropdownMenu.Item>
								<DropdownMenu.Item class="menu-item" onSelect={() => openAction('update')}>
									<CircleArrowUp size={15} aria-hidden="true" />
									{m.device_change_version()}
								</DropdownMenu.Item>
								{#if deployment.previousVersion}
									<DropdownMenu.Item class="menu-item" onSelect={() => openAction('rollback')}>
										<Undo2 size={15} aria-hidden="true" />
										{m.action_rollback({ version: labelVersion(deployment.previousVersion) })}
									</DropdownMenu.Item>
								{/if}
							{/if}
							<DropdownMenu.Item class="menu-item" onSelect={() => (renameOpen = true)}>
								<Pencil size={15} aria-hidden="true" />
								{deployment.label ? m.action_rename() : m.action_name()}
							</DropdownMenu.Item>
							<DropdownMenu.Item class="menu-item">
								{#snippet child({ props })}
									<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve()d path plus query -->
									<a {...props} href={duplicateHref}>
										<Copy size={15} aria-hidden="true" />
										{m.device_duplicate()}
									</a>
								{/snippet}
							</DropdownMenu.Item>
							<DropdownMenu.Separator class="menu-separator" />
							<DropdownMenu.Item class="menu-item" onSelect={() => (deleteOpen = true)}>
								<Trash2 size={15} aria-hidden="true" />
								{m.delete_action()}
							</DropdownMenu.Item>
						</DropdownMenu.Content>
					</DropdownMenu.Portal>
				</DropdownMenu.Root>
			{/if}
		{/snippet}
	</PageHeader>

	{#if detail.error}
		<Callout tone="warn" title={m.deployment_stale_title()} live>
			{m.deployments_stale_body({ detail: detail.error.message })}
		</Callout>
	{/if}

	{#if attention.length}
		<Callout tone={attention[0].rank === 0 ? 'fail' : 'warn'} title={m.devices_filter_attention()}>
			<ul class="attention" aria-label={m.devices_filter_attention()}>
				{#each attention as item (`${item.evidence}:${item.reason}`)}
					<li>
						<strong>{item.reason}</strong>
						<span class="when">
							{item.source}
							{#if item.at}
								· <time datetime={item.at}>{formatTimestamp(item.at)}</time>{/if}
							·
							<button
								type="button"
								class="inline-action"
								onclick={() => showEvidence(item.evidence)}
							>
								{evidenceLabels[item.evidence]()}
							</button>
						</span>
					</li>
				{/each}
			</ul>
			{#if banner === 'issue'}
				{deployment.runtimeState === 'missing'
					? m.runtime_recreate_help()
					: m.runtime_diagnostics_unavailable()}
			{:else if banner === 'failure'}
				<strong>
					{current === 'allocation-failed'
						? m.device_failure_title({ host: latest?.host ?? m.hop_unknown_host() })
						: m.device_restarting_title({ count: latest?.restarts ?? 0 })}
				</strong>
				<div class="failure">
					{#if latest?.jobVersion !== undefined}
						<p class="when">
							{m.device_failure_job_version({
								version: labelVersion(deployment.version),
								job: latest.jobVersion
							})}
						</p>
					{/if}
					<div class="failure-actions">
						{#if admin && deployment.previousVersion}
							<Button size="sm" icon={Undo2} onclick={() => openAction('rollback')}>
								{m.action_rollback({ version: labelVersion(deployment.previousVersion) })}
							</Button>
						{/if}
						{#if latest?.logsUrl}
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external operator-configured Nomad UI -->
							<a class="logs" href={latest.logsUrl} rel="noreferrer" target="_blank">
								{m.allocations_nomad_logs()}
								<ExternalLink size={13} aria-hidden="true" />
							</a>
						{/if}
					</div>
				</div>
			{:else if banner === 'hint' && hint}
				<p>{hint()}</p>
				{#if current === 'check-failed'}
					<p class="when">{evidenceText(deployment.communicationEvidence)}</p>
					{#if latest?.logsUrl}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external operator-configured Nomad UI -->
						<a class="logs" href={latest.logsUrl} rel="noreferrer" target="_blank">
							{m.allocations_nomad_logs()}
							<ExternalLink size={13} aria-hidden="true" />
						</a>
					{/if}
				{/if}
			{/if}
		</Callout>
	{/if}
	{#if banner === 'image' && images.data}
		<Callout tone="warn" title={m.device_image_problem_title()}>
			<p>{imageDistributionSummary(images.data)}</p>
			{#if admin}
				<a href={resolve('/(app)/environment/nomad')}>{m.device_image_problem_link()}</a>
			{/if}
		</Callout>
	{:else if banner === 'before-start'}
		<Callout tone="warn" title={m.device_before_start_title()}>
			<ul class="tasks">
				{#if secrets.length}
					<li>
						{m.stage_next_secrets({
							variable: `nomad/jobs/driverhub-${deployment.nodeId}`
						})}
						<code>{secrets.join(', ')}</code>
					</li>
				{/if}
				{#if deployment.requiresOriginalStopped}
					<li>{m.deployment_migration_body()}</li>
				{/if}
			</ul>
		</Callout>
	{/if}

	<DetailTabs
		bind:value={tab}
		label={m.device_tabs_label()}
		tabs={[
			{ value: 'overview', label: m.device_tab_overview(), panel: overviewPanel },
			{
				value: 'allocations',
				label: m.deployment_tab_allocations(),
				count: deployment.allocations.length,
				panel: allocationsPanel
			},
			{
				value: 'events',
				label: m.device_tab_events(),
				count: events.data?.length,
				panel: eventsPanel
			},
			{
				value: 'evaluations',
				label: m.deployment_tab_evaluations(),
				count: evaluations.data?.length,
				panel: evaluationsPanel
			},
			{
				value: 'versions',
				label: m.deployment_tab_history(),
				count: history.data?.length,
				panel: historyPanel
			}
		]}
	/>
	{#if admin}
		<LifecycleDialog
			bind:open={actionOpen}
			{action}
			{configure}
			{fixedVersion}
			{deployment}
			{targets}
			{labelVersion}
			{published}
			onReload={refresh}
			onApplied={applied}
		/>
		<DeleteDeploymentDialog bind:open={deleteOpen} {deployment} onDeleted={deleted} />
		<RenameDialog
			bind:open={renameOpen}
			nodeId={deployment.nodeId}
			label={deployment.label}
			onRenamed={renamed}
		/>
	{/if}

	{#snippet overviewPanel()}
		<div class="overview">
			<div id="device-status" tabindex="-1"><StatusStrip {deployment} /></div>
			{#if deployment.replicaCount !== undefined}
				<ReplicaPlacement {deployment} />
			{/if}
			<div class="layout">
				<div class="column">
					<DetailSection title={m.deployment_configuration_title()}>
						{#snippet actions()}
							{#if secrets.length}
								<HelpTip
									label={m.deployment_configuration_title()}
									help={m.deployment_configuration_note({ nodeId: deployment.nodeId })}
								/>
							{/if}
							{#if admin && !issue}
								<Button size="sm" onclick={() => openAction('update', { configure: true })}>
									{m.configure_edit()}
								</Button>
							{/if}
						{/snippet}
						<ConfigurationList settings={deployment.settings} />
						{#if admin && !issue && deployment.requested === 'stopped' && deployment.deviceRevision !== undefined}
							{#each secrets as key (`${deployment.nodeId}:${key}`)}
								<DeviceSecret
									nodeId={deployment.nodeId}
									deviceRevision={deployment.deviceRevision}
									secretKey={key}
								/>
							{/each}
						{/if}
					</DetailSection>
					<div id="device-videoipath" tabindex="-1">
						<DetailSection title={m.vip_device_status()}>
							<div class="node-id">
								<span class="with-help">
									{m.device_videoipath_node_id()}
									<HelpTip
										label={m.device_videoipath_node_id()}
										help={m.device_videoipath_help()}
									/>
								</span>
								<span class="with-copy">
									<code>{deployment.nodeId}</code>
									<CopyButton value={deployment.nodeId} label={m.facts_copy_node_id()} />
								</span>
							</div>
							<Facts>
								<dt>{m.integration_title()}</dt>
								<dd>{integrationStage(deployment)}</dd>
								<dt>{m.integration_inspect_reachability()}</dt>
								<dd>{videoIPathConnectivity(deployment).label}</dd>
								{#if deployment.approvalEvidence.endpoint}
									<dt>{m.vip_inventory_endpoint()}</dt>
									<dd>{deployment.approvalEvidence.endpoint}</dd>
								{/if}
								{#if deployment.approvalEvidence.observedAt}
									<dt>{m.vip_status_observed()}</dt>
									<dd>{formatTimestamp(deployment.approvalEvidence.observedAt)}</dd>
								{/if}
								{#if vip}
									<dt>{m.vip_inventory_id()}</dt>
									<dd>{vip.id}</dd>
									{#if topologySyncIssue(vip.syncSeverity)}
										<dt>{m.integration_sync_issue()}</dt>
										<dd>{topologySyncIssue(vip.syncSeverity)}</dd>
									{/if}
									<dt>{m.vip_inventory_label()}</dt>
									<dd>{displayStatus(vip.label)}</dd>
									<dt>{m.vip_state_name()}</dt>
									<dd>{displayStatus(vip.stateName)}</dd>
									<dt>{m.vip_state_detail()}</dt>
									<dd class="vip-detail">{displayStatus(vip.state)}</dd>
									<dt>{m.vip_connectivity()}</dt>
									<dd class="vip-detail">{displayStatus(vip.connectivity)}</dd>
									<dt>{m.vip_device_alarms()}</dt>
									<dd class="vip-detail">{displayStatus(vip.alarms)}</dd>
								{/if}
							</Facts>
							{#if deployment.approvalEvidence.sources}
								<ReaderSources sources={deployment.approvalEvidence.sources} />
							{/if}
							{#if deployment.approval === 'unknown'}
								{@const missing = deployment.approvalEvidence.reason === 'reader_not_configured'}
								<p class="muted">
									{missing
										? m.vip_reader_missing()
										: m.vip_reader_problem({
												reason: readerReason(deployment.approvalEvidence.reason)
											})}
									{#if missing && admin}
										<a href={resolve('/(app)/environment/videoipath')}>{m.vip_status_settings()}</a>
									{:else}
										<a href={resolve('/(app)/environment/videoipath')}>{m.vip_status_reader()}</a>
									{/if}
								</p>
							{/if}
						</DetailSection>
					</div>
				</div>
				<DetailSection title={m.deployment_device_title()}>
					<Facts>
						{#if deployment.binding}
							<dt>{m.facts_nomad_target()}</dt>
							<dd>{deployment.binding.address} · {deployment.binding.namespace}</dd>
						{/if}
						<dt>{m.facts_driver()}</dt>
						<dd>
							<a href={resolve('/(app)/drivers/[driverId]', { driverId: deployment.driverId })}>
								{deployment.driverId}
							</a>
						</dd>
						<dt>{m.facts_version()}</dt>
						<dd>
							<span class="mono">{labelVersion(deployment.version)}</span>
							{#if admin && !issue}
								<button type="button" class="inline-action" onclick={() => openAction('update')}>
									{m.device_change_version_short()}
								</button>
							{/if}
							{#if deployment.previousVersion}
								<span class="secondary">
									{m.facts_previous_version({ version: labelVersion(deployment.previousVersion) })}
								</span>
							{/if}
						</dd>
					</Facts>
					<div class="technical">
						<DeviceFacts {deployment} />
					</div>
				</DetailSection>
			</div>
		</div>
	{/snippet}

	{#snippet allocationsPanel()}
		{#if issue}<p class="panel-note">{m.runtime_diagnostics_unavailable()}</p>
		{:else if deployment.allocations.length}
			<AllocationsTable
				allocations={deployment.allocations}
				currentId={status?.allocation?.id}
				standbyIds={deployment.replicaCount !== undefined
					? (deployment.standbyAllocationIds ?? [])
					: undefined}
				logsFor={admin ? deployment.nodeId : undefined}
			/>
		{:else}
			<p class="panel-note">{m.deployment_no_allocations()}</p>
		{/if}
	{/snippet}

	{#snippet eventsPanel()}
		<div class="panel-bar">
			<HelpTip label={m.device_tab_events()} help={m.events_note()} />
		</div>
		{#if events.data?.length}
			<EventsTable events={events.data} />
		{:else if events.error}
			<p class="panel-note">{m.deployment_panel_error({ detail: events.error.message })}</p>
		{:else if events.data}
			<p class="panel-note">{m.events_empty()}</p>
		{:else}
			<Loading label={m.events_loading()} />
		{/if}
	{/snippet}

	{#snippet historyPanel()}
		{#if issue}<p class="panel-note">{m.runtime_diagnostics_unavailable()}</p>
		{:else if history.data?.length}
			<HistoryTable history={history.data} currentRevision={deployment.revision} {labelVersion} />
		{:else if history.error}
			<p class="panel-note">{m.deployment_panel_error({ detail: history.error.message })}</p>
		{:else if history.data}
			<p class="panel-note">{m.deployment_no_history()}</p>
		{:else}
			<Loading label={m.deployment_history_loading()} />
		{/if}
	{/snippet}

	{#snippet evaluationsPanel()}
		<div class="panel-bar">
			<HelpTip label={m.deployment_tab_evaluations()} help={m.deployment_evaluations_note()} />
		</div>
		{#if rollout.data}<p class="panel-note">
				{m.deployment_rollout({ version: rollout.data.jobVersion, status: rollout.data.status })}
			</p>
		{:else if rollout.error}<p class="panel-note">
				{m.deployment_panel_error({ detail: rollout.error.message })}
			</p>{/if}
		{#if issue}<p class="panel-note">{m.runtime_diagnostics_unavailable()}</p>
		{:else if evaluations.data?.length}
			<EvaluationsTable evaluations={evaluations.data} />
		{:else if evaluations.error}
			<p class="panel-note">
				{m.deployment_panel_error({ detail: evaluations.error.message })}
			</p>
		{:else if evaluations.data}
			<p class="panel-note">{m.deployment_no_evaluations()}</p>
		{:else}
			<Loading label={m.deployment_evaluations_loading()} />
		{/if}
	{/snippet}
{/if}

<style>
	.attention {
		display: grid;
		gap: var(--space-2);
		padding: 0;
		list-style: none;
		overflow-wrap: anywhere;
	}
	.attention .when {
		display: block;
	}
	.vip-detail {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.overview {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		padding-bottom: var(--space-5);
	}

	#device-status > :global(.strip) {
		border-bottom: 1px solid var(--border);
	}

	.column {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		min-width: 0;
	}

	.tasks {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding-left: var(--space-5);
	}

	.tasks code {
		overflow-wrap: anywhere;
	}

	.node-id {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		margin-bottom: var(--space-3);
	}

	.node-id .with-help {
		color: var(--text-3);
	}

	.with-help {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
	}

	/* The node ID wraps beside its copy button instead of pushing it to its own line. */
	.with-copy {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		min-width: 0;
	}

	.with-copy code {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.with-copy :global(.icon-button) {
		flex: none;
		margin-top: -0.3rem;
	}

	.technical {
		margin-top: var(--space-3);
		padding-top: var(--space-3);
		border-top: 1px solid var(--border);
	}

	.failure {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.when {
		color: var(--text-2);
		font-size: var(--text-sm);
	}

	.failure-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		margin-top: var(--space-1);
	}

	.logs {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	.inline-action {
		margin-left: var(--space-2);
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent-text);
		font: inherit;
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}

	.inline-action:hover {
		text-decoration: underline;
	}

	.secondary {
		display: block;
		color: var(--text-3);
		font-size: var(--text-sm);
	}

	.layout {
		display: grid;
		grid-template-columns: minmax(0, 3fr) minmax(19rem, 2fr);
		align-items: start;
		gap: var(--space-5);
	}

	@media (max-width: 68rem) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
	}

	.panel-note {
		padding: var(--space-4);
		color: var(--text-2);
	}

	.footnote,
	.muted {
		color: var(--text-3);
		font-size: var(--text-sm);
	}

	.panel-bar {
		display: flex;
		justify-content: flex-end;
		padding: var(--space-2) var(--space-4) 0;
	}

	.panel-note.footnote {
		padding-top: 0;
	}
</style>
