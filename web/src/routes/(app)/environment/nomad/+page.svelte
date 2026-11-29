<script lang="ts">
	import { untrack } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { getApi } from '#lib/api/context.js';
	import { deploymentKeys } from '#lib/deployments/queries.js';
	import { m } from '#lib/paraglide/messages.js';
	import { imageDistributionSummary } from '#lib/system/image-distribution.js';
	import { siteProblem, type SiteProblem } from '#lib/site/problems.js';
	import {
		canKeepNomadToken,
		configureNomad,
		datacentersProblem,
		environmentQuery,
		namespaceProblem,
		nomadInput,
		isRemotePlainHttp,
		nomadOrigin,
		revisionFor,
		siteKeys,
		siteQuery,
		type NomadTokenChoice,
		type Site
	} from '#lib/site/settings.js';
	import { getSession } from '#lib/session/session.svelte.js';
	import JobsForm from '#lib/site/JobsForm.svelte';
	import ImageDistributionFacts from '#lib/system/ImageDistributionFacts.svelte';
	import { imageStateLabel } from '#lib/system/image-distribution.js';
	import {
		imageDistributionQuery,
		nomadConnectionQuery,
		nomadClientsQuery,
		systemKeys,
		type ImageDistribution,
		type NomadClient
	} from '#lib/system/queries.js';
	import DetailSection from '#lib/ui/DetailSection.svelte';
	import DetailTabs from '#lib/ui/DetailTabs.svelte';
	import Facts from '#lib/ui/Facts.svelte';
	import ListToolbar from '#lib/ui/ListToolbar.svelte';
	import StateIndicator from '#lib/ui/StateIndicator.svelte';
	import Table from '#lib/ui/Table.svelte';
	import StatusStrip, { type StatusCell } from '#lib/ui/StatusStrip.svelte';
	import type { IndicatorTone } from '#lib/ui/indicator.js';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import HelpTip from '#lib/ui/HelpTip.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import Checkbox from '#lib/ui/Checkbox.svelte';
	import RadioGroup from '#lib/ui/RadioGroup.svelte';
	import TextField from '#lib/ui/TextField.svelte';

	const api = getApi();
	const queryClient = useQueryClient();
	const session = getSession();
	const admin = $derived(session.isAdmin);
	// The saved configuration is for administrators; everyone sees the live status.
	const site = createQuery(() => ({ ...siteQuery(api), enabled: admin }));
	const environment = createQuery(() => ({ ...environmentQuery(api), enabled: admin }));
	const images = createQuery(() => imageDistributionQuery(api));
	let tab = $state<string>();
	const imageTone: Record<ImageDistribution['state'], IndicatorTone> = {
		not_configured: 'muted',
		unavailable: 'fail',
		starting: 'progress',
		copying: 'progress',
		ready: 'ok',
		failing: 'fail'
	};
	const downloadOverride = $derived(
		environment.data?.find((entry) => entry.name === 'DRIVER_HUB_DISTRIBUTION_ADDRESS')?.value
	);
	const connection = createQuery(() => nomadConnectionQuery(api));

	let address = $state('');
	let distributionAddress = $state('');
	let namespace = $state('default');
	let datacenters = $state('dc1');
	let tokenChoice = $state<NomadTokenChoice>('replace');
	let token = $state('');
	let plainHttp = $state(false);
	/** The settings the form was filled from; saving against them detects concurrent changes. */
	let basis = $state<Site | null>(null);
	let attempted = $state(false);
	let busy = $state(false);
	let problem = $state<SiteProblem | null>(null);
	let saved = $state(false);

	function fill(settings: Site) {
		address = settings.nomad.address ?? '';
		distributionAddress = settings.nomad.distributionAddress ?? '';
		namespace = settings.nomad.namespace;
		datacenters = settings.nomad.datacenters.join(', ');
		tokenChoice = settings.nomad.tokenConfigured
			? 'keep'
			: settings.nomad.address
				? 'none'
				: 'replace';
		token = '';
		plainHttp = settings.nomad.plainHttp;
		basis = settings;
		attempted = false;
	}

	$effect(() => {
		const settings = site.data;
		if (settings && basis === null) untrack(() => fill(settings));
	});

	const origin = $derived(nomadOrigin(address));
	// Only a token on its way to another machine over plain HTTP needs the operator's permission.
	const remotePlain = $derived(isRemotePlainHttp(origin));
	const sendsToken = $derived(tokenChoice !== 'none');
	const keepAvailable = $derived(
		site.data ? canKeepNomadToken(site.data, origin, namespace) : false
	);
	// A token is only kept for the cluster and namespace it was saved for.
	$effect(() => {
		if (!keepAvailable && tokenChoice === 'keep') untrack(() => (tokenChoice = 'replace'));
	});
	const targetChanges = $derived(
		Boolean(site.data?.nomad.address) &&
			origin !== null &&
			(origin !== site.data?.nomad.address || namespace.trim() !== site.data?.nomad.namespace)
	);

	const addressError = $derived(attempted && !origin ? m.nomad_error_address() : null);
	const namespaceError = $derived(attempted ? namespaceProblem(namespace) : null);
	const datacentersError = $derived(attempted ? datacentersProblem(datacenters) : null);
	const plainHttpError = $derived(
		attempted && remotePlain && sendsToken && !plainHttp ? m.nomad_error_plain_http() : null
	);
	const tokenError = $derived(
		attempted && tokenChoice === 'replace' && !token.trim() ? m.nomad_error_token() : null
	);

	const tokenOptions = $derived([
		{
			value: 'keep' as const,
			label: m.nomad_token_keep(),
			description: keepAvailable
				? m.nomad_token_keep_description()
				: m.nomad_token_keep_unavailable(),
			disabled: !keepAvailable
		},
		{ value: 'replace' as const, label: m.nomad_token_replace() },
		{
			value: 'none' as const,
			label: m.nomad_token_none(),
			description: m.nomad_token_none_description()
		}
	]);

	const connectionState = $derived.by((): { tone: IndicatorTone; label: string } => {
		if (connection.error) return { tone: 'fail', label: m.nomad_state_error() };
		switch (connection.data?.state) {
			case 'connected':
				return { tone: 'ok', label: m.nomad_state_connected() };
			case 'no_leader':
				return { tone: 'warn', label: m.nomad_state_no_leader() };
			case 'not_configured':
				return { tone: 'muted', label: m.nomad_state_not_configured() };
			default:
				return { tone: 'neutral', label: m.readiness_checking() };
		}
	});
	const clients = createQuery(() => nomadClientsQuery(api));
	const clientList = $derived(clients.data?.clients ?? []);
	// Clients in the datacenters Hub places drivers in, and those that can take one now.
	const hubClients = $derived(clientList.filter((client) => client.inDatacenters));
	const usable = $derived(
		hubClients.filter((client) => client.status === 'ready' && client.eligible && !client.draining)
	);
	const unusable = $derived(hubClients.length - usable.length);
	let clientSearch = $state('');
	const CLIENT_FILTERS = ['all', 'usable', 'unusable'] as const;
	type ClientFilter = (typeof CLIENT_FILTERS)[number];
	let clientFilter = $state<ClientFilter>('all');
	const isUsable = (client: NomadClient) =>
		client.status === 'ready' && client.eligible && !client.draining;
	const matchesClient = (client: NomadClient, value: ClientFilter) =>
		value === 'all' || (value === 'usable') === isUsable(client);
	const visibleClients = $derived(
		clientList.filter(
			(client) =>
				matchesClient(client, clientFilter) &&
				[client.name, client.datacenter].some((text) =>
					text.toLocaleLowerCase().includes(clientSearch.trim().toLocaleLowerCase())
				)
		)
	);
	const clientFilters = $derived(
		CLIENT_FILTERS.map((value) => ({
			value,
			label:
				value === 'all'
					? m.activity_filter_all()
					: value === 'usable'
						? m.nomad_clients_filter_usable()
						: m.nomad_clients_filter_unusable(),
			count: clientList.filter((client) => matchesClient(client, value)).length
		}))
	);
	const clientTone: Record<NomadClient['status'], IndicatorTone> = {
		ready: 'ok',
		initializing: 'progress',
		down: 'fail',
		disconnected: 'warn',
		unknown: 'warn'
	};
	const clientStatus: Record<NomadClient['status'], () => string> = {
		ready: m.nomad_client_ready,
		initializing: m.nomad_client_initializing,
		down: m.nomad_client_down,
		disconnected: m.nomad_client_disconnected,
		unknown: m.state_unknown
	};
	const imageServiceLabel: Record<string, () => string> = {
		running: m.nomad_client_image_running,
		pending: m.nomad_client_image_pending,
		failed: m.nomad_client_image_failed,
		lost: m.nomad_client_image_lost
	};
	const imageServiceTone: Record<string, IndicatorTone> = {
		running: 'ok',
		pending: 'progress',
		failed: 'fail',
		lost: 'fail'
	};

	const cells = $derived<StatusCell[]>([
		{
			id: 'connection',
			label: m.nomad_connection_title(),
			tone: connectionState.tone,
			state: connectionState.label,
			sub: connection.data?.state === 'connected' ? connection.data.namespace : undefined,
			explanation: m.nomad_current_note()
		},
		{
			id: 'clients',
			label: m.nomad_clients_title(),
			tone: !clientList.length ? 'muted' : usable.length === hubClients.length ? 'ok' : 'warn',
			state: clients.data?.reason
				? m.nomad_clients_no_access_short()
				: clientList.length
					? m.nomad_clients_ready({ ready: usable.length, total: hubClients.length })
					: '—',
			sub: unusable ? m.nomad_clients_unusable({ count: unusable }) : undefined
		},
		{
			id: 'images',
			label: m.images_title(),
			tone: images.data ? imageTone[images.data.state] : images.error ? 'fail' : 'neutral',
			state: images.data
				? imageStateLabel(images.data.state)
				: images.error
					? m.nomad_state_error()
					: m.readiness_checking(),
			sub: images.data?.running
				? m.images_clients_value({ upToDate: images.data.upToDate, running: images.data.running })
				: undefined,
			explanation: m.images_note()
		},
		{
			id: 'stored',
			label: m.images_count(),
			tone: 'neutral',
			state: String(images.data?.images ?? '—')
		}
	]);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		attempted = true;
		problem = null;
		saved = false;
		if (!origin || namespaceProblem(namespace) || datacentersProblem(datacenters)) return;
		if (tokenChoice === 'replace' && !token.trim()) return;
		if (remotePlain && sendsToken && !plainHttp) return;
		if (!basis || !site.data) return;
		busy = true;
		try {
			const result = await configureNomad(
				api,
				nomadInput(revisionFor(basis, site.data, 'nomad'), {
					address,
					distributionAddress: downloadOverride ? undefined : distributionAddress,
					namespace,
					datacenters,
					tokenChoice,
					token,
					plainHttp: remotePlain && plainHttp
				})
			);
			queryClient.setQueryData(siteKeys.settings(), result);
			fill(result);
			saved = true;
			void queryClient.invalidateQueries({ queryKey: systemKeys.all });
			void queryClient.invalidateQueries({ queryKey: deploymentKeys.all });
		} catch (error) {
			problem = siteProblem(error);
			if (problem.kind === 'conflict') {
				const fresh = await site.refetch();
				if (fresh.data) fill(fresh.data);
			}
		} finally {
			busy = false;
		}
	}
</script>

<PageHeader title={m.nav_nomad()}>
	{#snippet meta()}
		<span data-testid="nomad-state"><StateIndicator variant="pill" {...connectionState} /></span>
		{#if connection.data?.state === 'connected'}
			<span class="mono">{connection.data.namespace}</span>
		{/if}
		{#if site.data?.nomad.address}<span class="mono">{site.data.nomad.address}</span>{/if}
	{/snippet}
	{#snippet actions()}
		{#if admin && tab !== 'configuration'}
			<Button onclick={() => (tab = 'configuration')}>{m.environment_edit()}</Button>
		{/if}
	{/snippet}
</PageHeader>

{#if connection.error}
	<Callout tone="fail" title={m.nomad_state_error()} live>{connection.error.message}</Callout>
{:else if images.data?.state === 'failing' || images.data?.state === 'unavailable'}
	<Callout tone="warn" title={m.images_title()}>
		{imageDistributionSummary(images.data)}
	</Callout>
{/if}

<DetailTabs
	label={m.nav_nomad()}
	bind:value={tab}
	tabs={[
		{ value: 'overview', label: m.device_tab_overview(), panel: overviewPanel },
		{
			value: 'clients',
			label: m.nomad_clients_title(),
			count: clients.data?.reason ? undefined : clientList.length,
			panel: clientsPanel
		},
		...(admin
			? [
					{
						value: 'configuration',
						label: m.environment_configuration(),
						panel: configurationPanel
					}
				]
			: [])
	]}
/>

{#snippet overviewPanel()}
	<div class="overview">
		<StatusStrip {cells} />
		<div class="layout">
			{#if admin}
				<DetailSection title={m.nomad_connection_title()}>
					{#if site.data}
						<Facts>
							<dt>{m.nomad_address()}</dt>
							<dd class="mono">{site.data.nomad.address ?? '—'}</dd>
							<dt>{m.nomad_namespace()}</dt>
							<dd class="mono">{site.data.nomad.namespace}</dd>
							<dt>{m.nomad_datacenters()}</dt>
							<dd class="mono">{site.data.nomad.datacenters.join(', ')}</dd>
							<dt>{m.nomad_token()}</dt>
							<dd>
								{site.data.nomad.tokenConfigured ? m.environment_saved() : m.environment_none()}
							</dd>
							<dt>{m.nomad_download_address()}</dt>
							<dd class="mono">
								{downloadOverride ?? site.data.nomad.distributionAddress ?? m.nomad_download_auto()}
							</dd>
							<dt>{m.nomad_ui_origin()}</dt>
							<dd class="mono">
								{site.data.deployment.nomadUiOrigin ?? m.environment_cluster_address()}
							</dd>
							<dt>{m.nomad_shared_writers()}</dt>
							<dd>{site.data.deployment.sharedWriters ? m.common_yes() : m.common_no()}</dd>
						</Facts>
					{:else if site.error}
						<p class="muted">{site.error.message}</p>
					{:else}
						<Loading label={m.site_loading()} />
					{/if}
				</DetailSection>
			{/if}
			<DetailSection title={m.images_title()}>
				{#snippet actions()}
					<HelpTip label={m.images_title()} help={m.images_note()} />
				{/snippet}
				{#if images.data}
					<ImageDistributionFacts status={images.data} />
				{:else if images.error}
					<p class="muted">{m.readiness_images_unknown({ detail: images.error.message })}</p>
				{:else}
					<Loading label={m.readiness_checking()} />
				{/if}
			</DetailSection>
		</div>
	</div>
{/snippet}

{#snippet clientsPanel()}
	{#if clients.error}
		<p class="panel muted">{clients.error.message}</p>
	{:else if !clients.data}
		<Loading label={m.readiness_checking()} />
	{:else if clients.data.reason === 'access_denied'}
		<p class="panel muted">{m.nomad_clients_no_access()}</p>
	{:else}
		<ListToolbar
			searchLabel={m.nomad_clients_search()}
			searchPlaceholder={m.nomad_clients_search()}
			bind:search={clientSearch}
			filterLabel={m.nomad_clients_filter_label()}
			filters={clientFilters}
			bind:filter={clientFilter}
		>
			{#snippet end()}
				<span>{m.list_count({ shown: visibleClients.length, total: clientList.length })}</span>
			{/snippet}
		</ListToolbar>
		{#if visibleClients.length}
			<Table label={m.nomad_clients_title()}>
				<thead>
					<tr>
						<th scope="col">{m.nomad_client_name()}</th>
						<th scope="col">{m.nomad_client_datacenter()}</th>
						<th scope="col">{m.nomad_client_status()}</th>
						<th scope="col">{m.nomad_client_scheduling()}</th>
						<th scope="col" class="numeric">{m.nav_devices()}</th>
						<th scope="col">{m.images_title()}</th>
						<th scope="col">{m.nomad_client_version()}</th>
					</tr>
				</thead>
				<tbody>
					{#each visibleClients as client (client.id)}
						<tr data-client={client.name}>
							<td>
								<span class="mono strong">{client.name}</span>
								{#if !client.inDatacenters}
									<span class="secondary">{m.nomad_client_outside()}</span>
								{/if}
							</td>
							<td class="mono">{client.datacenter || '—'}</td>
							<td>
								<StateIndicator
									variant="pill"
									tone={clientTone[client.status]}
									label={clientStatus[client.status]()}
								/>
							</td>
							<td>
								{#if client.draining}
									<StateIndicator tone="warn" label={m.nomad_client_draining()} />
								{:else if client.eligible}
									<StateIndicator tone="ok" label={m.nomad_client_eligible()} />
								{:else}
									<StateIndicator tone="muted" label={m.nomad_client_ineligible()} />
								{/if}
							</td>
							<td class="numeric mono">{client.devices || '—'}</td>
							<td>
								{#if client.imageService}
									<StateIndicator
										tone={imageServiceTone[client.imageService] ?? 'warn'}
										label={imageServiceLabel[client.imageService]?.() ?? m.state_unknown()}
									/>
								{:else}
									<span class="secondary">—</span>
								{/if}
							</td>
							<td class="mono">{client.version || '—'}</td>
						</tr>
					{/each}
				</tbody>
			</Table>
		{:else}
			<p class="panel muted">
				{clientList.length ? m.nomad_clients_no_match() : m.nomad_clients_none()}
			</p>
		{/if}
	{/if}
{/snippet}

{#snippet configurationPanel()}
	{#if site.error}
		<div class="panel">
			<Callout tone="fail" title={m.site_error_title()} live>{site.error.message}</Callout>
		</div>
	{:else if !site.data}
		<Loading label={m.site_loading()} />
	{:else}
		<div class="configuration">
			<form class="form" onsubmit={submit} novalidate>
				<DetailSection title={m.nomad_connection_title()}>
					<div class="fields">
						{#if saved}<Callout tone="ok" title={m.nomad_saved()} live />{/if}
						{#if problem}
							<Callout tone={problem.kind === 'conflict' ? 'warn' : 'fail'} live>
								{problem.message}
							</Callout>
						{/if}
						<TextField
							label={m.nomad_address()}
							bind:value={address}
							placeholder="nomad.site.example"
							autocomplete="off"
							spellcheck={false}
							hint={origin ? m.nomad_address_resolved({ origin }) : m.nomad_address_hint()}
							error={addressError}
						/>
						<div class="pair">
							<TextField
								label={m.nomad_namespace()}
								bind:value={namespace}
								autocomplete="off"
								spellcheck={false}
								error={namespaceError}
							/>
							<TextField
								label={m.nomad_datacenters()}
								bind:value={datacenters}
								autocomplete="off"
								spellcheck={false}
								hint={m.nomad_datacenters_hint()}
								error={datacentersError}
							/>
						</div>
						<RadioGroup legend={m.nomad_token()} options={tokenOptions} bind:value={tokenChoice} />
						{#if tokenChoice === 'replace'}
							<TextField
								label={m.nomad_token_field()}
								type="password"
								autocomplete="off"
								bind:value={token}
								hint={m.nomad_token_field_hint()}
								error={tokenError}
							/>
						{/if}
						{#if remotePlain && sendsToken}
							<Checkbox bind:checked={plainHttp} hint={m.nomad_plain_http_hint()}>
								{m.nomad_plain_http()}
							</Checkbox>
							{#if plainHttpError}<Callout tone="fail" live>{plainHttpError}</Callout>{/if}
						{/if}
						{#if targetChanges && site.data.videoipath.url}
							<Callout tone="warn" title={m.nomad_target_change_title()}>
								{m.nomad_target_change_body()}
							</Callout>
						{/if}
						{#if downloadOverride}
							<TextField
								label={m.nomad_download_address()}
								value={downloadOverride}
								readonly
								hint={m.nomad_download_override()}
							/>
						{:else}
							<TextField
								label={m.nomad_download_address()}
								bind:value={distributionAddress}
								placeholder={m.nomad_download_auto()}
								autocomplete="off"
								spellcheck={false}
								hint={m.nomad_download_hint()}
							/>
						{/if}
						<div class="submit">
							<Button variant="primary" type="submit" {busy}>{m.nomad_submit()}</Button>
							<span class="note">{m.nomad_submit_note()}</span>
						</div>
					</div>
				</DetailSection>
			</form>
			<JobsForm site={site.data} reload={async () => (await site.refetch()).data} />
		</div>
	{/if}
{/snippet}

<style>
	.overview {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		padding-bottom: var(--space-5);
	}

	.overview > :global(.strip) {
		border-bottom: 1px solid var(--border);
	}

	.layout {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr));
		align-items: start;
		gap: var(--space-5);
	}

	.configuration {
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
		max-width: 52rem;
		padding: var(--space-4) 0 var(--space-5);
	}

	.fields {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.pair {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
		gap: var(--space-4);
	}

	.submit {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
	}

	.note,
	.muted {
		color: var(--text-2);
		font-size: var(--text-sm);
	}

	.panel {
		padding: var(--space-4);
	}

	.strong {
		font-weight: var(--weight-semibold);
	}

	.secondary {
		display: block;
		color: var(--text-3);
		font-size: var(--text-sm);
	}

	.numeric {
		font-variant-numeric: tabular-nums;
		text-align: right;
	}
</style>
