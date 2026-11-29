<script lang="ts">
	import { untrack } from 'svelte';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { getApi } from '#lib/api/context.js';
	import { errorMessage } from '#lib/api/messages.js';
	import { operationKey } from '#lib/api/operation-key.js';
	import { catalogDrivers } from '#lib/catalog/drivers.js';
	import { retainedQuery } from '#lib/catalog/queries.js';
	import ConfigurationFields from '#lib/deployments/ConfigurationFields.svelte';
	import {
		fieldErrorText,
		fieldProblems,
		initialValues,
		secretReferences,
		settingsFromValues,
		type SettingValues
	} from '#lib/deployments/configuration-form.js';
	import {
		actionProblem,
		applyAction,
		previewAction,
		type Preview
	} from '#lib/deployments/lifecycle.js';
	import { deploymentKeys, deploymentQuery } from '#lib/deployments/queries.js';
	import {
		deployForm,
		nodeIdProblem,
		stageDeployment,
		stageProblem,
		type StageBody,
		type StageProblem
	} from '#lib/deployments/stage.js';
	import { deviceName, imageDigest, labelProblem } from '#lib/deployments/view.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getSession } from '#lib/session/session.svelte.js';
	import { getNotices } from '#lib/shell/notices.js';
	import { capabilitiesQuery, systemKeys } from '#lib/system/queries.js';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Card from '#lib/ui/Card.svelte';
	import Checkbox from '#lib/ui/Checkbox.svelte';
	import Dialog from '#lib/ui/Dialog.svelte';
	import Facts from '#lib/ui/Facts.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import RadioGroup from '#lib/ui/RadioGroup.svelte';
	import SelectField from '#lib/ui/SelectField.svelte';
	import TextField from '#lib/ui/TextField.svelte';

	const api = getApi();
	const session = getSession();
	const notices = getNotices();
	const client = useQueryClient();
	const formId = $props.id();
	const capabilities = createQuery(() => capabilitiesQuery(api));
	const cluster = $derived(capabilities.data?.nomadConfigured === true);
	const siteAvailable = $derived(capabilities.data?.videoIPathConfigured === true);
	const retained = createQuery(() => retainedQuery(api));
	const drivers = $derived(
		catalogDrivers({ published: [], retained: retained.data ?? [] }).filter(
			(driver) => driver.newestDownloaded !== undefined
		)
	);

	// The catalog links here with the release already chosen; Duplicate also names a device to copy.
	const requested = new URL(location.href).searchParams;
	let driverId = $state(requested.get('driver') ?? '');
	let version = $state(requested.get('version') ?? '');
	const from = requested.get('from');
	const source = createQuery(() => ({
		...deploymentQuery(api, from ?? ''),
		enabled: from !== null && /^[0-9a-f-]{36}$/.test(from),
		refetchInterval: false
	}));
	let copied = false;

	const driver = $derived(drivers.find((entry) => entry.driverId === driverId));
	const downloadedVersions = $derived(
		(driver?.versions ?? []).filter((entry) => entry.retained !== undefined)
	);
	const release = $derived(downloadedVersions.find((entry) => entry.version === version)?.retained);
	// Default to the newest downloaded version of whichever driver is chosen.
	$effect(() => {
		if (driver && !downloadedVersions.some((entry) => entry.version === version)) {
			untrack(() => (version = driver.newestDownloaded?.version ?? ''));
		}
	});
	$effect(() => {
		if (retained.data && !drivers.some((entry) => entry.driverId === driverId)) {
			untrack(() => (driverId = drivers[0]?.driverId ?? ''));
		}
	});

	let optionsOpen = $state(false);
	let startNow = $state(true);
	let identity = $state<'new' | 'replace'>('new');
	let existingId = $state('');
	let connection = $state<'site' | 'manual'>('site');
	let label = $state('');
	let values = $state<SettingValues>({});
	let attempted = $state(false);
	let reviewOpen = $state(false);
	let busy = $state(false);
	let problem = $state<StageProblem | null>(null);
	let review = $state<{ body: StageBody; nodeId: string; plan: Preview } | null>(null);
	/** A new device's node ID; also the request key, so retrying cannot create a second device. */
	let key = $state(operationKey());
	/** The request last sent for real. Changing anything after an unclear outcome needs a new key. */
	let attemptedBody = '';
	/** Node ID of a device an unanswered request may have created. */
	let possiblyStaged = $state<string | null>(null);

	const inheritSite = $derived(siteAvailable && connection === 'site');
	const path = $derived({ driverId, version });
	const form = createQuery(() => ({
		queryKey: ['deployments', 'stage-form', path, inheritSite],
		queryFn: () => deployForm(api, path, { inheritSite }),
		enabled: capabilities.data !== undefined && release !== undefined
	}));

	// A duplicate starts from the source device's connection choice and name.
	$effect(() => {
		const original = source.data;
		if (!original) return;
		untrack(() => {
			if (!label) label = m.add_device_copy_name({ name: deviceName(original) });
			connection = original.inheritsSite ? 'site' : 'manual';
		});
	});

	// Keep what the operator typed when the form changes shape, for example to manual settings.
	// A duplicate's first form starts from the source device's configuration.
	$effect(() => {
		const data = form.data;
		if (!data) return;
		untrack(() => {
			if (source.data && !copied && data.inheritsSite === source.data.inheritsSite) {
				copied = true;
				values = initialValues(data, source.data.settings);
				return;
			}
			values = { ...initialValues(data), ...pick(values, data) };
		});
	});

	function pick(current: SettingValues, data: NonNullable<typeof form.data>): SettingValues {
		const names = new Set(data.fields.map((field) => field.name));
		return Object.fromEntries(Object.entries(current).filter(([name]) => names.has(name)));
	}

	const nodeId = $derived(identity === 'replace' ? existingId.trim() : key);
	const labelField = $derived(
		form.data?.fields.find(
			(f) =>
				f.source === 'operator' &&
				f.env === 'DRIVER_DEVICE_LABEL' &&
				f.type === 'string' &&
				!f.secret
		)
	);
	const driverForm = $derived(
		form.data && {
			...form.data,
			fields: form.data.fields.filter((f) => f.name !== labelField?.name)
		}
	);
	const setupValues = $derived(
		labelField ? { ...values, [labelField.name]: label.trim() } : values
	);
	const reported = $derived(problem?.kind === 'settings' ? problem.fields : []);
	// Site-supplied inputs this release cannot accept: the site has to change, not the form.
	const siteIssues = $derived(
		form.data?.validation.errors.filter((issue) =>
			form.data?.fields.some((f) => f.source === 'site' && f.name === issue.field)
		) ?? []
	);
	const problems = $derived(
		form.data ? fieldProblems(form.data, setupValues, reported) : new Map<string, string>()
	);
	/** The API allows unnamed devices, but every device set up here gets a name. */
	const nameProblem = (value: string) =>
		value.trim() ? labelProblem(value) : m.stage_error_name_required();
	const nameError = $derived(
		attempted ? (nameProblem(label) ?? (labelField && problems.get(labelField.name))) : null
	);
	const idError = $derived(attempted && identity === 'replace' ? nodeIdProblem(existingId) : null);
	const variable = $derived(`nomad/jobs/driverhub-${nodeId || '…'}`);
	const releaseName = $derived(release?.displayName ?? driverId);

	function body(): StageBody {
		const settings = form.data ? settingsFromValues(form.data, setupValues) : {};
		return {
			...path,
			settings,
			inheritSite,
			label: label.trim(),
			...(identity === 'replace' && { nodeId: existingId.trim() })
		};
	}

	async function preview(event: SubmitEvent) {
		event.preventDefault();
		attempted = true;
		problem = null;
		if (!form.data || busy || !release) return;
		if (nameProblem(label) || (identity === 'replace' && nodeIdProblem(existingId))) return;
		const issues = fieldProblems(form.data, setupValues);
		if (issues.size) {
			if (
				form.data.fields.some((f) => issues.has(f.name) && (!f.required || f.default !== undefined))
			)
				optionsOpen = true;
			return;
		}
		busy = true;
		try {
			const request = body();
			// The form check knows about identity inputs; the dry run plans the job itself.
			const checked = await deployForm(api, path, {
				inheritSite,
				nodeId,
				settings: request.settings
			});
			if (!checked.validation.valid) {
				problem = {
					kind: 'settings',
					message: m.stage_problem_configuration(),
					fields: checked.validation.errors
				};
				return;
			}
			const plan = await stageDeployment(api, request, key, true);
			if ('preview' in plan) {
				review = { body: request, nodeId, plan };
				reviewOpen = true;
			}
		} catch (error) {
			problem = stageProblem(error, false);
		} finally {
			busy = false;
		}
	}

	async function stage() {
		if (!review || busy || !session.isAdmin) return;
		const serialized = JSON.stringify(review.body);
		if (attemptedBody && attemptedBody !== serialized && review.body.nodeId === undefined) {
			// A different request may not reuse the key of one whose outcome is unknown.
			key = operationKey();
			review = null;
			reviewOpen = false;
			problem = { kind: 'other', message: m.stage_problem_preview_again() };
			return;
		}
		attemptedBody = serialized;
		busy = true;
		problem = null;
		try {
			const submission = await stageDeployment(api, review.body, key, false);
			if (!('nodeId' in submission)) return;
			if (deployNow) {
				const target = { nodeId: submission.nodeId, revision: submission.revision };
				let applying = false;
				try {
					const plan = await previewAction(api, 'start', target);
					if (!plan.schedulable) throw new Error('placement');
					applying = true;
					await applyAction(api, 'start', target);
				} catch (error) {
					notices.leave(`/devices/${submission.nodeId}`, {
						tone: 'warn',
						title: m.stage_start_attention(),
						body:
							error instanceof Error && error.message === 'placement'
								? m.stage_no_placement()
								: actionProblem(error, applying ? 'apply' : 'preview').message
					});
				}
			}
			void client.invalidateQueries({ queryKey: deploymentKeys.all });
			void client.invalidateQueries({ queryKey: systemKeys.all });
			await goto(resolve('/(app)/devices/[nodeId]', { nodeId: submission.nodeId }));
		} catch (error) {
			problem = stageProblem(error, true);
			if (problem.kind === 'uncertain') possiblyStaged = review.nodeId;
			if (problem.kind === 'settings') {
				review = null;
				reviewOpen = false;
			}
		} finally {
			busy = false;
		}
	}

	async function saveOnly() {
		attempted = true;
		if (
			busy ||
			!session.isAdmin ||
			!form.data ||
			nameError ||
			idError ||
			fieldProblems(form.data, setupValues).size
		)
			return;
		busy = true;
		problem = null;
		try {
			const result = await stageDeployment(api, { ...body(), saveOnly: true }, key, false);
			if ('nodeId' in result) {
				void client.invalidateQueries({ queryKey: deploymentKeys.all });
				await goto(resolve('/(app)/devices/[nodeId]', { nodeId: result.nodeId }));
			}
		} catch (error) {
			problem = stageProblem(error, true);
		} finally {
			busy = false;
		}
	}

	/** Closing the review drops its plan; after a refused request the next one gets a new key. */
	$effect(() => {
		if (reviewOpen || !review) return;
		untrack(() => {
			if (busy) return;
			review = null;
			if (problem?.kind !== 'uncertain' && attemptedBody) {
				key = operationKey();
				attemptedBody = '';
			}
		});
	});

	const driverOptions = $derived(
		drivers.map((entry) => ({
			value: entry.driverId,
			label: `${entry.name} (${entry.driverId})`
		}))
	);
	const versionOptions = $derived(
		downloadedVersions.map((entry) => ({ value: entry.version, label: entry.version }))
	);
	const identityOptions = $derived([
		{
			value: 'new' as const,
			label: m.stage_identity_new(),
			description: m.stage_identity_new_description()
		},
		{
			value: 'replace' as const,
			label: m.stage_identity_replace(),
			description: m.stage_identity_replace_description()
		}
	]);
	const connectionOptions = $derived([
		{
			value: 'site' as const,
			label: m.stage_connection_site(),
			description: m.stage_connection_site_description()
		},
		{
			value: 'manual' as const,
			label: m.stage_connection_manual(),
			description: m.stage_connection_manual_description()
		}
	]);
	const secrets = $derived(review ? secretReferences(review.body.settings ?? {}) : []);
	const deployNow = $derived(startNow && !review?.body.nodeId && !secrets.length);
	const cancel = resolve('/(app)');
</script>

<a class="back-link" href={cancel}>
	<ArrowLeft size={15} aria-hidden="true" />
	{m.nav_devices()}
</a>

<PageHeader title={source.data ? m.add_device_duplicate_title() : m.add_device_title()} />

{#if capabilities.error || retained.error}
	<Callout tone="fail" title={errorMessage(capabilities.error ?? retained.error)} live />
{:else if !capabilities.data || !retained.data}
	<Card><Loading label={m.stage_form_loading()} /></Card>
{:else if !cluster}
	<Callout tone="warn" title={m.setup_no_cluster_title()}>
		<p>{m.setup_no_cluster_body()}</p>
		{#if session.isAdmin}<a href={resolve('/(app)/settings')}>{m.devices_open_site_setup()}</a>{/if}
	</Callout>
{:else if !drivers.length}
	<Card>
		<div class="panel">
			<Callout title={m.add_device_none_title()}>{m.add_device_none_body()}</Callout>
			<div>
				<Button variant="primary" href={resolve('/(app)/catalog')}>
					{m.add_device_open_catalog()}
				</Button>
			</div>
		</div>
	</Card>
{:else}
	<form id={formId} class="layout" onsubmit={preview} novalidate>
		<div class="sections">
			{#if possiblyStaged}
				<Callout tone="warn" title={m.stage_possibly_staged_title()}>
					{m.stage_possibly_staged_body({ nodeId: possiblyStaged })}
					<a href={resolve('/(app)/devices/[nodeId]', { nodeId: possiblyStaged })}>
						{m.stage_possibly_staged_link()}
					</a>
				</Callout>
			{/if}
			{#if problem && !reviewOpen}
				<Callout tone="fail" title={problem.message} live>
					{#if problem.kind === 'pool'}
						<a href={resolve('/(app)/settings/videoipath')}>{m.stage_problem_pool_link()}</a>
					{/if}
				</Callout>
			{/if}

			<Card title={m.add_device_section_release()}>
				<div class="grid">
					<SelectField
						label={m.add_device_driver()}
						options={driverOptions}
						bind:value={driverId}
					/>
					<SelectField
						label={m.setup_version()}
						options={versionOptions}
						bind:value={version}
						disabled={versionOptions.length < 2}
					/>
				</div>
				<p class="note">
					{m.add_device_other()}
					<a href={resolve('/(app)/catalog')}>{m.add_device_catalog_link()}</a>
				</p>
			</Card>

			<Card title={m.add_device_section_identity()}>
				<div class="stack">
					<TextField
						label={m.stage_name()}
						bind:value={label}
						autocomplete="off"
						hint={labelField ? m.stage_advertised_name_hint() : m.stage_name_hint()}
						error={nameError}
					/>
					<RadioGroup legend={m.stage_identity()} options={identityOptions} bind:value={identity} />
					{#if identity === 'replace'}
						<TextField
							label={m.stage_node_id()}
							bind:value={existingId}
							autocomplete="off"
							spellcheck={false}
							placeholder="00000000-0000-4000-8000-000000000000"
							hint={m.stage_node_id_hint()}
							error={idError}
						/>
					{/if}
				</div>
			</Card>

			<Card title={m.add_device_section_configuration()}>
				{#if form.error}
					<Callout tone="fail" title={m.stage_form_error()} live>{form.error.message}</Callout>
				{:else if !driverForm}
					<Loading label={m.stage_form_loading()} />
				{:else}
					<div class="stack">
						{#if siteIssues.length}
							<Callout tone="fail" title={m.compat_site()} live>
								{#each siteIssues as issue (issue.field)}
									<p>{issue.field}: {fieldErrorText(issue.code)}</p>
								{/each}
								<a href={resolve('/(app)/settings/videoipath')}>{m.readiness_open_settings()}</a>
							</Callout>
						{/if}
						<!-- Before the driver's own inputs: entering the connection manually adds some. -->
						{#if siteAvailable}
							<RadioGroup
								legend={m.stage_connection()}
								options={connectionOptions}
								bind:value={connection}
							/>
						{/if}
						<fieldset class="settings">
							<legend>{m.setup_driver_settings()}</legend>
							<ConfigurationFields
								form={driverForm}
								bind:values
								{problems}
								showProblems={attempted}
								{variable}
								group="required"
							/>
						</fieldset>
						<details bind:open={optionsOpen}>
							<summary>{m.stage_options()}</summary>
							<div class="stack">
								<ConfigurationFields
									form={driverForm}
									bind:values
									{problems}
									showProblems={attempted}
									{variable}
									group="optional"
								/>
							</div>
						</details>
					</div>
				{/if}
			</Card>
		</div>

		<aside class="summary">
			<Card title={m.add_device_section_summary()}>
				<div class="stack">
					<Facts>
						<dt>{m.stage_review_release()}</dt>
						<dd>
							{#if release}<span class="mono">{driverId} {version}</span>{:else}—{/if}
						</dd>
						<dt>{m.stage_review_name()}</dt>
						<dd>{label.trim() || '—'}</dd>
						<dt>{m.stage_identity()}</dt>
						<dd>
							{identity === 'replace' ? m.add_device_identity_kept() : m.add_device_identity_new()}
						</dd>
						{#if siteAvailable}
							<dt>{m.stage_review_connection()}</dt>
							<dd>{inheritSite ? m.stage_review_site() : m.stage_connection_manual_review()}</dd>
						{/if}
					</Facts>
					{#if identity === 'new'}
						<Checkbox bind:checked={startNow} hint={m.stage_start_now_hint()}>
							{m.stage_start_now()}
						</Checkbox>
					{/if}
					<div class="actions">
						<Button
							variant="primary"
							type="submit"
							{busy}
							disabled={!form.data || !release || siteIssues.length > 0}
							fullWidth
						>
							{m.stage_preview()}
						</Button>
						{#if session.isAdmin}<Button onclick={saveOnly} disabled={busy || !release}>
								{m.device_save_only()}
							</Button>{/if}
						<Button variant="ghost" href={cancel} fullWidth>{m.common_cancel()}</Button>
					</div>
				</div>
			</Card>
		</aside>
	</form>

	<Dialog
		bind:open={reviewOpen}
		title={m.add_device_review_title({ name: review?.body.label ?? label })}
		description={m.preview_description()}
		width="md"
		dismissible={!busy}
	>
		{#if review}
			<div class="stack">
				<Facts>
					<dt>{m.stage_review_release()}</dt>
					<dd>{releaseName} · <span class="mono">{version}</span></dd>
					<dt>{m.facts_node_id()}</dt>
					<dd><code>{review.nodeId}</code></dd>
					<dt>{m.stage_review_connection()}</dt>
					<dd>
						{review.body.inheritSite ? m.stage_review_site() : m.stage_connection_manual_review()}
					</dd>
					<dt>{m.preview_image()}</dt>
					<dd><code>{imageDigest(review.plan.image)}</code></dd>
					<dt>{m.add_device_after()}</dt>
					<dd>{deployNow ? m.add_device_after_start() : m.add_device_after_stopped()}</dd>
				</Facts>
				{#if secrets.length || review.body.nodeId}
					<Callout tone="warn" title={m.device_before_start_title()}>
						<ul class="steps">
							{#if secrets.length}
								<li>
									{m.stage_next_secrets({ variable: `nomad/jobs/driverhub-${review.nodeId}` })}
									<code>{secrets.join(', ')}</code>
								</li>
							{/if}
							{#if review.body.nodeId}<li>{m.stage_next_original()}</li>{/if}
						</ul>
					</Callout>
				{/if}
				{#if problem}
					<Callout
						tone={problem.kind === 'uncertain' ? 'warn' : 'fail'}
						title={problem.message}
						live
					>
						{#if problem.kind === 'pool'}
							<a href={resolve('/(app)/settings/videoipath')}>{m.stage_problem_pool_link()}</a>
						{/if}
					</Callout>
				{/if}
				{#if !session.isAdmin}<p class="note">{m.preview_viewer_note()}</p>{/if}
			</div>
		{/if}
		{#snippet footer()}
			<Button variant="ghost" disabled={busy} onclick={() => (reviewOpen = false)}>
				{session.isAdmin ? m.common_cancel() : m.common_close()}
			</Button>
			{#if session.isAdmin}
				<Button variant="primary" {busy} onclick={stage}>
					{problem?.kind === 'uncertain'
						? m.stage_retry()
						: deployNow
							? m.stage_deploy()
							: m.stage_apply()}
				</Button>
			{/if}
		{/snippet}
	</Dialog>
{/if}

<style>
	.back-link {
		display: inline-flex;
		align-items: center;
		align-self: flex-start;
		gap: var(--space-2);
		margin-bottom: calc(-1 * var(--space-3));
		color: var(--text-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		text-decoration: none;
	}

	.back-link:hover {
		color: var(--text);
	}

	.layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(17rem, 20rem);
		align-items: start;
		gap: var(--space-5);
	}

	@media (max-width: 60rem) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
	}

	.sections {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		min-width: 0;
	}

	.summary {
		position: sticky;
		top: var(--space-5);
	}

	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
		gap: var(--space-4);
	}

	.stack,
	.panel {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.panel {
		max-width: 44rem;
	}

	.actions {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.settings {
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
	}

	.settings legend {
		padding: 0;
		margin-bottom: var(--space-3);
		font-weight: var(--weight-semibold);
	}

	.steps {
		margin: var(--space-1) 0 0;
		padding-left: var(--space-5);
	}

	.steps li + li {
		margin-top: var(--space-1);
	}

	summary {
		cursor: pointer;
	}

	details[open] summary {
		margin-bottom: var(--space-3);
	}

	dd code {
		overflow-wrap: anywhere;
	}

	.note {
		margin-top: var(--space-3);
		color: var(--text-2);
		font-size: var(--text-sm);
	}
</style>
