<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { untrack } from 'svelte';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { resolve } from '$app/paths';
	import { getApi } from '#lib/api/context.js';
	import { unwrap } from '#lib/api/client.js';
	import type { ResponseBody } from '#lib/api/types.js';
	import { ApiError } from '#lib/api/errors.js';
	import { deploymentKeys, deploymentsQuery } from '#lib/deployments/queries.js';
	import { freshObservations } from '#lib/deployments/observations.svelte.js';
	import { deviceName, shortId } from '#lib/deployments/view.js';
	import { m } from '#lib/paraglide/messages.js';
	import { siteProblem, type SiteProblem } from '#lib/site/problems.js';
	import {
		configureVideoIPath,
		parseTokens,
		removeToken,
		siteKeys,
		siteQuery,
		tokenProblem,
		videoIPathEndpoint,
		type Site,
		type VideoIPathInput
	} from '#lib/site/settings.js';
	import { getSession } from '#lib/session/session.svelte.js';
	import {
		capabilitiesQuery,
		checkVideoIPathNow,
		systemKeys,
		videoIPathStatusKey,
		videoIPathStatusQuery
	} from '#lib/system/queries.js';
	import { readerReason } from '#lib/system/reader.js';
	import DetailSection from '#lib/ui/DetailSection.svelte';
	import DetailTabs from '#lib/ui/DetailTabs.svelte';
	import Facts from '#lib/ui/Facts.svelte';
	import StateIndicator from '#lib/ui/StateIndicator.svelte';
	import StatusStrip, { type StatusCell } from '#lib/ui/StatusStrip.svelte';
	import type { IndicatorTone } from '#lib/ui/indicator.js';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Checkbox from '#lib/ui/Checkbox.svelte';
	import HelpTip from '#lib/ui/HelpTip.svelte';
	import ConfirmDialog from '#lib/ui/ConfirmDialog.svelte';
	import CopyButton from '#lib/ui/CopyButton.svelte';
	import IconButton from '#lib/ui/IconButton.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import RadioGroup from '#lib/ui/RadioGroup.svelte';
	import Table from '#lib/ui/Table.svelte';
	import TextArea from '#lib/ui/TextArea.svelte';
	import TextField from '#lib/ui/TextField.svelte';

	type Mode = Site['videoipath']['tokenMode'];

	const api = getApi();
	const queryClient = useQueryClient();
	const session = getSession();
	const admin = $derived(session.isAdmin);
	// The saved configuration is for administrators; everyone sees what Hub observes.
	const site = createQuery(() => ({ ...siteQuery(api), enabled: admin }));
	const capabilities = createQuery(() => capabilitiesQuery(api));
	const deployments = createQuery(() => deploymentsQuery(api));
	// The same status the dashboard reads, so both report the reader alike.
	const status = createQuery(() => ({
		...videoIPathStatusQuery(api, admin),
		enabled: capabilities.data?.videoIPathConfigured === true
	}));
	const reader = $derived(status.data?.reader);
	const readerFailing = $derived(reader?.state === 'failing');
	let tab = $state<string>();
	const devices = $derived(new Map((deployments.data ?? []).map((d) => [d.nodeId, d])));

	let address = $state('');
	let tls = $state(true);
	let mode = $state<Mode>('per-device');
	let tokens = $state('');
	let sharedToken = $state('');
	let readerUsername = $state('');
	let readerPassword = $state('');
	let removeReader = $state(false);
	let revision = $state<number | null>(null);
	let attempted = $state(false);
	let busy = $state(false);
	let problem = $state<SiteProblem | null>(null);
	/** Shows the field for more tokens; a new target or an empty pool always shows it. */
	let addingTokens = $state(false);
	type Check = ResponseBody<'/site/videoipath/check', 'post'>;
	let check = $state<
		Check | { endpoint: string; state: 'checking' | 'unknown'; httpStatus: null } | null
	>(null);
	let checkSequence = 0;
	const checkMessage = {
		checking: m.videoipath_check_pending,
		auth_required: m.videoipath_check_auth,
		upgrade_required: m.videoipath_check_upgrade,
		not_found: m.videoipath_check_missing,
		unexpected: m.videoipath_check_unexpected,
		unreachable: m.videoipath_check_unreachable,
		tls_failed: m.videoipath_check_tls,
		timeout: m.videoipath_check_timeout,
		unknown: m.videoipath_check_unknown
	};

	/**
	 * Opening the page shares the pollers' recent probe. "Check again" probes and reads VideoIPath
	 * now, and every view that shows VideoIPath status takes the answer at once.
	 */
	async function checkSavedTarget(endpoint: string, fresh = false) {
		const sequence = ++checkSequence;
		check = { endpoint, state: 'checking', httpStatus: null };
		try {
			if (fresh) {
				const result = await checkVideoIPathNow(api);
				queryClient.setQueryData(videoIPathStatusKey(admin), result.status);
				if (sequence === checkSequence) check = result.check;
			} else {
				const result = await unwrap(api.POST('/site/videoipath/check'));
				if (sequence === checkSequence) check = result;
			}
		} catch {
			if (sequence === checkSequence) check = { endpoint, state: 'unknown', httpStatus: null };
		}
	}

	type PoolToken = Site['videoipath']['pool'][number];
	let removing = $state<PoolToken | null>(null);
	let removeOpen = $state(false);
	let removeBusy = $state(false);
	let removeProblem = $state<string | null>(null);

	async function confirmRemove() {
		if (!removing || !site.data) return;
		removeBusy = true;
		removeProblem = null;
		try {
			const result = await removeToken(api, removing.tokenFingerprint, site.data.revision);
			queryClient.setQueryData(siteKeys.settings(), result);
			// The form keeps what the operator typed; only the revision moves on.
			revision = result.revision;
			toast.info(
				m.videoipath_token_removed({
					fingerprint: removing.tokenFingerprint.slice(0, 16)
				}),
				{ description: m.videoipath_token_revoke() }
			);
			removeOpen = false;
		} catch (error) {
			removeProblem = siteProblem(error).message;
			if (error instanceof ApiError && error.code === 'token_in_use') {
				removeProblem = m.videoipath_token_in_use();
			}
			void site.refetch();
		} finally {
			removeBusy = false;
		}
	}

	function fill(settings: Site) {
		address = settings.videoipath.url ?? '';
		tls = !address || address.startsWith('wss://');
		mode = settings.videoipath.tokenMode;
		tokens = sharedToken = '';
		readerUsername = settings.videoipath.inventoryReaderUsername ?? '';
		readerPassword = '';
		removeReader = false;
		revision = settings.revision;
		attempted = false;
	}

	$effect(() => {
		const settings = site.data;
		if (settings && revision === null) untrack(() => fill(settings));
	});

	const current = $derived(site.data?.videoipath);
	$effect(() => {
		const url = current?.url;
		if (url)
			untrack(() => {
				if (check?.endpoint !== url) void checkSavedTarget(url);
			});
	});
	const endpointResponded = $derived(
		check?.state === 'auth_required' || check?.state === 'upgrade_required'
	);
	const endpoint = $derived(videoIPathEndpoint(address, tls));
	const secure = $derived(endpoint ? endpoint.startsWith('wss://') : tls);

	function changeTls(enabled: boolean) {
		tls = enabled;
		// Preserve an explicit port, even when it was the old scheme's default.
		address = address.trim().replace(/^(?:https?|wss?):\/\//i, enabled ? 'wss://' : 'ws://');
	}
	/** Editing the endpoint retains the credentials for the selected mode. */
	const samePool = $derived(current?.url != null && mode === current.tokenMode);
	const newTokens = $derived(parseTokens(tokens));
	const keepsShared = $derived(samePool && mode === 'shared' && current?.tokenConfigured === true);
	const showTokenField = $derived(
		!samePool || addingTokens || (current?.pool.length ?? 0) === 0 || newTokens.length > 0
	);
	const usernameChanged = $derived(
		readerUsername.trim() !== (current?.inventoryReaderUsername ?? '')
	);
	const readerError = $derived(
		attempted &&
			secure &&
			!removeReader &&
			(usernameChanged || readerPassword !== '') &&
			(!readerUsername.trim() || !readerPassword)
			? m.inventory_reader_pair()
			: null
	);
	const changed = $derived(
		removeReader ||
			usernameChanged ||
			readerPassword !== '' ||
			endpoint !== current?.url ||
			!samePool ||
			(mode === 'per-device' ? newTokens.length > 0 : sharedToken.trim() !== '')
	);

	const addressError = $derived(attempted && !endpoint ? m.videoipath_error_address() : null);
	const tokensError = $derived.by(() => {
		if (!attempted || mode !== 'per-device') return null;
		if (!samePool && newTokens.length === 0) return m.videoipath_error_tokens_required();
		return newTokens.map(tokenProblem).find(Boolean) ?? null;
	});
	const sharedError = $derived(
		attempted && mode === 'shared' && (!keepsShared || sharedToken.trim() !== '')
			? tokenProblem(sharedToken.trim())
			: null
	);

	const modeOptions = $derived([
		{
			value: 'per-device' as const,
			label: m.videoipath_mode_per_device(),
			description: m.videoipath_mode_per_device_description()
		},
		{
			value: 'shared' as const,
			label: m.videoipath_mode_shared(),
			description: m.videoipath_mode_shared_description()
		}
	]);

	function input(): VideoIPathInput {
		const body: VideoIPathInput = {
			revision: revision ?? 0,
			address: endpoint ?? address.trim(),
			tokenMode: mode
		};
		if (mode === 'per-device') body.tokens = newTokens;
		else if (sharedToken.trim()) body.token = sharedToken.trim();
		if (removeReader) body.inventoryReader = null;
		else if (secure && readerPassword)
			body.inventoryReader = { username: readerUsername.trim(), password: readerPassword };
		return body;
	}

	const configured = $derived(
		capabilities.data?.videoIPathConfigured === true || Boolean(current?.url)
	);
	const readRows = freshObservations(() => deployments.data ?? []);
	const rows = $derived(readRows().filter((row) => row.requested !== 'stopped'));
	// Whether Hub reads device status: every device says so, so viewers can see it too.
	const readerConfigured = $derived(
		current ? current.inventoryReaderUsername !== null : status.data?.readerConfigured
	);
	const listed = $derived(rows.filter((row) => row.approval === 'verified').length);
	const targetState = $derived.by((): { tone: IndicatorTone; label: string } => {
		if (!configured) return { tone: 'muted', label: m.videoipath_state_not_configured() };
		if (!current?.url || !check || check.endpoint !== current.url) {
			if (!admin && status.data && !status.error && status.data.state !== 'unverified') {
				const answered = ['auth_required', 'upgrade_required'].includes(status.data.state);
				return {
					tone: answered ? 'ok' : 'warn',
					label: answered ? m.videoipath_status_reachable() : m.videoipath_status_problem()
				};
			}
			return { tone: 'neutral', label: m.videoipath_state_configured() };
		}
		if (check.state === 'checking')
			return { tone: 'progress', label: m.videoipath_status_checking() };
		return endpointResponded
			? { tone: 'ok', label: m.videoipath_status_reachable() }
			: { tone: 'fail', label: m.videoipath_status_problem() };
	});
	/** An answering endpoint is not enough: a failing reader leaves every device's status unknown. */
	const headerState = $derived(
		readerFailing && targetState.tone === 'ok'
			? { tone: 'warn' as const, label: m.videoipath_status_reader_problem() }
			: targetState
	);
	const readerCell = $derived.by((): Omit<StatusCell, 'id' | 'label'> => {
		const sub = current?.inventoryReaderUsername ?? undefined;
		if (readerConfigured === undefined) return { tone: 'neutral', state: m.state_unknown() };
		if (!readerConfigured) return { tone: 'muted', state: m.status_not_read() };
		if (reader?.state === 'failing')
			return {
				tone: 'warn',
				state: m.videoipath_reader_failing(),
				sub: readerReason(reader.reason ?? 'unknown'),
				at: reader.observedAt
			};
		if (reader?.state === 'reading')
			return { tone: 'ok', state: m.videoipath_reader_reading(), sub, at: reader.observedAt };
		return { tone: 'neutral', state: m.environment_saved(), sub };
	});
	const cells = $derived.by((): StatusCell[] => {
		const result: StatusCell[] = [
			{
				id: 'target',
				label: m.videoipath_connection_title(),
				tone: targetState.tone,
				state: targetState.label,
				sub: current?.url ?? undefined
			}
		];
		// Only a per-device pool has a state: it runs out as devices are added. The token mode
		// itself is configuration, listed under Connection.
		if (current?.url && current.tokenMode === 'per-device') {
			result.push({
				id: 'tokens',
				label: m.videoipath_tokens_title(),
				tone: current.availableTokens === 0 ? 'warn' : 'ok',
				state: m.videoipath_pool_available({ count: current.availableTokens ?? 0 }),
				sub: m.videoipath_pool_assigned({ count: current.assignments.length })
			});
		}
		result.push(
			{ id: 'reader', label: m.inventory_reader_title(), ...readerCell },
			{
				id: 'inventory',
				label: m.videoipath_in_inventory(),
				tone: 'neutral',
				state: readerFailing
					? m.state_unknown()
					: reader?.state === 'reading' && deployments.data && !deployments.error
						? m.videoipath_added_count({ added: listed, total: rows.length })
						: '—'
			}
		);
		return result;
	});

	function editTokens() {
		addingTokens = true;
		tab = 'configuration';
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		attempted = true;
		problem = null;
		if (!endpoint || tokensError || sharedError || readerError || revision === null) return;
		if (mode === 'per-device' && !samePool && newTokens.length === 0) return;
		busy = true;
		try {
			const previousCount = samePool ? (current?.pool.length ?? 0) : 0;
			const result = await configureVideoIPath(api, input());
			queryClient.setQueryData(siteKeys.settings(), result);
			fill(result);
			const added = result.videoipath.pool.length - previousCount;
			toast.success(added > 0 ? m.videoipath_saved_tokens({ count: added }) : m.videoipath_saved());
			void queryClient.invalidateQueries({ queryKey: systemKeys.all });
			void queryClient.invalidateQueries({ queryKey: deploymentKeys.all });
			if (result.videoipath.url) await checkSavedTarget(result.videoipath.url);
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

<PageHeader title={m.nav_videoipath()}>
	{#snippet meta()}
		<span data-testid="videoipath-state">
			<StateIndicator variant="pill" tone={headerState.tone} label={headerState.label} />
		</span>
		{#if current?.url}<span class="mono">{current.url}</span>{/if}
	{/snippet}
	{#snippet actions()}
		{#if admin && current?.url}
			<Button
				disabled={busy || check?.state === 'checking'}
				onclick={() => current?.url && checkSavedTarget(current.url, true)}
			>
				{m.videoipath_check_again()}
			</Button>
		{/if}
		{#if admin && tab !== 'configuration'}
			<Button onclick={() => (tab = 'configuration')}>{m.environment_edit()}</Button>
		{/if}
	{/snippet}
</PageHeader>

{#if site.error}
	<Callout tone="fail" title={m.site_error_title()} live>{site.error.message}</Callout>
{:else if current?.url && check && check.endpoint === current.url && check.state !== 'checking' && !endpointResponded}
	<Callout tone="warn" title={m.videoipath_status_problem()} live>
		{checkMessage[check.state]({ endpoint: check.endpoint, code: check.httpStatus ?? '—' })}
	</Callout>
{:else if current?.url && current.tokenMode === 'per-device' && current.availableTokens === 0}
	<Callout tone="warn" title={m.videoipath_pool_empty_title()}>
		{m.videoipath_pool_empty_body()}
	</Callout>
{/if}
{#if reader?.state === 'failing'}
	<Callout tone="warn" title={m.videoipath_reader_problem_title()} live>
		{m.videoipath_reader_problem_body({ reason: readerReason(reader.reason ?? 'unknown') })}
	</Callout>
{/if}

<DetailTabs
	label={m.nav_videoipath()}
	bind:value={tab}
	tabs={[
		{ value: 'overview', label: m.device_tab_overview(), panel: overviewPanel },
		...(admin && current?.tokenMode === 'per-device' && current.url
			? [
					{
						value: 'tokens',
						label: m.videoipath_pool_title(),
						count: current.pool.length,
						panel: tokensPanel
					}
				]
			: []),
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
		{#if current}
			<DetailSection title={m.videoipath_connection_title()}>
				<Facts>
					<dt>{m.videoipath_address()}</dt>
					<dd class="mono">{current.url ?? '—'}</dd>
					<dt>{m.videoipath_mode()}</dt>
					<dd>
						{current.tokenMode === 'per-device'
							? m.videoipath_mode_per_device()
							: m.videoipath_mode_shared()}
					</dd>
					<dt>{m.inventory_reader_user()}</dt>
					<dd>{current.inventoryReaderUsername ?? m.environment_none()}</dd>
				</Facts>
			</DetailSection>
		{:else if admin && !site.error}
			<Loading label={m.site_loading()} />
		{/if}
	</div>
{/snippet}

{#snippet tokensPanel()}
	{#if current}
		<div class="panel-bar">
			<Button size="sm" onclick={editTokens}>{m.videoipath_tokens_add_action()}</Button>
		</div>
		{#if current.pool.length}
			<Table label={m.videoipath_pool_title()}>
				<thead>
					<tr>
						<th scope="col">{m.videoipath_assignment_fingerprint()}</th>
						<th scope="col">{m.videoipath_token_status()}</th>
						<th scope="col">
							<span class="visually-hidden">{m.users_column_actions()}</span>
						</th>
					</tr>
				</thead>
				<tbody>
					{#each current.pool as token (token.tokenFingerprint)}
						{@const device = token.nodeId ? devices.get(token.nodeId) : undefined}
						{@const gone = token.nodeId !== null && deployments.isSuccess && !device}
						<tr>
							<td>
								<span class="fingerprint">
									<code title={token.tokenFingerprint}>
										{token.tokenFingerprint.slice(0, 16)}…
									</code>
									<CopyButton
										value={token.tokenFingerprint}
										label={m.videoipath_copy_fingerprint()}
									/>
								</span>
							</td>
							<td>
								{#if token.nodeId === null}
									{m.videoipath_token_unused()}
								{:else if gone}
									<span class="gone">
										{m.videoipath_token_deleted({ nodeId: shortId(token.nodeId) })}
									</span>
								{:else}
									{m.videoipath_token_reserved()}
									<a href={resolve('/(app)/devices/[nodeId]', { nodeId: token.nodeId })}>
										{device ? deviceName(device) : shortId(token.nodeId)}
									</a>
								{/if}
							</td>
							<td class="action">
								{#if token.nodeId === null || gone}
									<IconButton
										size="sm"
										icon={Trash2}
										label={m.videoipath_token_remove_label({
											fingerprint: token.tokenFingerprint.slice(0, 16)
										})}
										onclick={() => {
											removing = token;
											removeOpen = true;
										}}
									/>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</Table>
		{:else}
			<p class="panel">{m.videoipath_pool_empty_body()}</p>
		{/if}
	{/if}
{/snippet}

{#snippet configurationPanel()}
	{#if !site.data || !current}
		<Loading label={m.site_loading()} />
	{:else}
		<!-- One form: where drivers connect, and the credentials they connect with. -->
		<form class="configuration" onsubmit={submit} novalidate>
			{#if problem}
				<Callout tone={problem.kind === 'conflict' ? 'warn' : 'fail'} live>
					{problem.message}
				</Callout>
			{/if}

			<DetailSection title={m.videoipath_connection_title()}>
				<div class="form">
					<TextField
						label={m.videoipath_address()}
						bind:value={address}
						placeholder="vip.site.example"
						autocomplete="off"
						spellcheck={false}
						hint={endpoint
							? m.videoipath_address_resolved({ endpoint })
							: m.videoipath_address_hint()}
						error={addressError}
					/>
					<Checkbox
						checked={secure}
						onchange={(event: Event & { currentTarget: HTMLInputElement }) =>
							changeTls(event.currentTarget.checked)}
						hint={secure ? m.videoipath_tls_on() : m.videoipath_tls_off()}
					>
						{m.videoipath_tls()}
					</Checkbox>
				</div>
			</DetailSection>

			<DetailSection title={m.videoipath_tokens_title()}>
				<div class="form">
					<RadioGroup legend={m.videoipath_mode()} options={modeOptions} bind:value={mode} />
					{#if mode === 'per-device'}
						{#if samePool && current.availableTokens === 0}
							<Callout tone="warn" title={m.videoipath_pool_empty_title()}>
								{m.videoipath_pool_empty_body()}
							</Callout>
						{/if}
						{#if showTokenField}
							<TextArea
								label={samePool ? m.videoipath_tokens_add() : m.videoipath_tokens_new()}
								bind:value={tokens}
								code
								spellcheck={false}
								autocomplete="off"
								hint={newTokens.length
									? m.videoipath_tokens_count({ count: newTokens.length })
									: m.videoipath_tokens_hint()}
								error={tokensError}
							/>
						{:else}
							<div>
								<Button size="sm" onclick={() => (addingTokens = true)}>
									{m.videoipath_tokens_add_action()}
								</Button>
							</div>
						{/if}
					{:else}
						<TextField
							label={m.videoipath_shared_token()}
							type="password"
							autocomplete="off"
							bind:value={sharedToken}
							hint={keepsShared ? m.videoipath_shared_keep_hint() : m.videoipath_shared_hint()}
							error={sharedError}
						/>
					{/if}
					{#if current.url && !samePool && endpoint}
						<Callout tone="warn" title={m.videoipath_new_pool_title()}>
							{m.videoipath_new_pool_body()}
						</Callout>
					{/if}
				</div>
			</DetailSection>

			<DetailSection title={m.inventory_reader_title()}>
				{#snippet actions()}
					<HelpTip label={m.inventory_reader_title()} help={m.inventory_reader_hint()} />
				{/snippet}
				<div class="form">
					<TextField
						label={m.inventory_reader_user()}
						bind:value={readerUsername}
						autocomplete="off"
						disabled={!secure || removeReader}
						required={Boolean(readerPassword)}
					/>
					<TextField
						label={m.inventory_reader_password()}
						bind:value={readerPassword}
						autocomplete="new-password"
						type="password"
						disabled={!secure || removeReader}
						error={readerError}
					/>
					{#if current.inventoryReaderUsername}<Checkbox bind:checked={removeReader}>
							{m.inventory_reader_clear()}
						</Checkbox>{/if}
				</div>
			</DetailSection>

			<div class="submit">
				<Button variant="primary" type="submit" {busy} disabled={!changed}>
					{m.videoipath_submit()}
				</Button>
				<span class="note">{m.videoipath_submit_note()}</span>
			</div>
		</form>
	{/if}
{/snippet}

{#if removing}
	<ConfirmDialog
		bind:open={removeOpen}
		title={m.videoipath_token_remove_title({ fingerprint: removing.tokenFingerprint.slice(0, 16) })}
		confirmLabel={m.videoipath_token_remove_confirm()}
		busy={removeBusy}
		problem={removeProblem}
		onConfirm={confirmRemove}
	>
		<p>{m.videoipath_token_remove_body()}</p>
		{#if removing.nodeId}<p>{m.videoipath_token_remove_deleted()}</p>{/if}
	</ConfirmDialog>
{/if}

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

	.configuration {
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
		max-width: 52rem;
		padding: var(--space-4) 0 var(--space-5);
	}

	.configuration > .submit,
	.configuration > :global(.callout) {
		margin: 0 var(--space-4);
	}

	.panel-bar {
		display: flex;
		justify-content: flex-end;
		padding: var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--border);
	}

	.panel {
		padding: var(--space-4);
		color: var(--text-2);
	}

	.form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.gone {
		color: var(--text-2);
	}

	.action {
		text-align: right;
	}

	.fingerprint {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}

	.submit {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
	}

	.note {
		color: var(--text-2);
		font-size: var(--text-sm);
	}
</style>
