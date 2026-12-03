<script lang="ts">
	import { untrack } from 'svelte';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Download from '@lucide/svelte/icons/download';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { getApi } from '#lib/api/context.js';
	import { Acquisitions } from '#lib/catalog/acquisitions.svelte.js';
	import { catalogKeys } from '#lib/catalog/queries.js';
	import { operationsQuery } from '#lib/operations/operations.js';
	import { capabilitiesQuery } from '#lib/system/queries.js';
	import { m } from '#lib/paraglide/messages.js';
	import Badge from '#lib/ui/Badge.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Checkbox from '#lib/ui/Checkbox.svelte';
	import Dialog from '#lib/ui/Dialog.svelte';
	import Facts from '#lib/ui/Facts.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import {
		actionProblem,
		applyAction,
		previewAction,
		settingsErrorText,
		type ActionInput,
		type ActionProblem,
		type AppliedChange,
		type LifecycleAction,
		type Preview
	} from './lifecycle';
	import PlacementFailures from './PlacementFailures.svelte';
	import type { Deployment } from './queries';
	import ConfigurationFields from './ConfigurationFields.svelte';
	import {
		fieldProblems,
		initialValues,
		settingsFromValues,
		type SettingValues
	} from './configuration-form';
	import { deployForm } from './stage';
	import { deviceName, imageDigest, shortDigest, type UpdateTarget } from './view';

	type Props = {
		open: boolean;
		action: LifecycleAction;
		/** The live deployment; the dialog keeps the revision it was opened with. */
		deployment: Deployment;
		/** Retained versions to update to, newest first. */
		targets: UpdateTarget[];
		labelVersion?: (version: string) => string;
		/** A newer version published upstream that is not retained yet. */
		published?: string;
		/** Update only: change the configuration and keep the current version. */
		configure?: boolean;
		/**
		 * Update only: go straight to the plan for this version, without the version list. A
		 * published version that is not downloaded yet is downloaded first.
		 */
		fixedVersion?: string;
		/** Reloads the deployment, resolving once the new state is shown. */
		onReload: () => Promise<unknown>;
		onApplied: (change: AppliedChange) => void;
	};

	let {
		open = $bindable(false),
		action,
		deployment,
		targets,
		labelVersion = (value) => value,
		published,
		configure = false,
		fixedVersion,
		onReload,
		onApplied
	}: Props = $props();

	const api = getApi();
	const client = useQueryClient();
	const formId = $props.id();
	let directUpdate = $state(false);

	// A newer version that is only published can be downloaded from here, then selected.
	const offerDownload = $derived(open && action === 'update' && !configure && !!published);
	const capabilities = createQuery(() => ({ ...capabilitiesQuery(api), enabled: offerDownload }));
	const background = $derived(capabilities.data?.asyncAcquisition === true);
	const operations = createQuery(() => ({
		...operationsQuery(api),
		enabled: offerDownload && background
	}));
	const acquisitions = new Acquisitions({
		api,
		client,
		operations: () => operations.data,
		background: () => background
	});
	/** The version a download was started for, selected once it is on this Hub. */
	let fetching = $state<string | undefined>();
	const downloadRunning = $derived(
		(operations.data ?? []).some(
			(op) =>
				op.state === 'running' &&
				op.kind === 'retain' &&
				op.target?.driverId === deployment.driverId &&
				op.target.version === published
		)
	);
	const downloadDone = $derived(
		(operations.data ?? []).some(
			(op) =>
				op.state === 'succeeded' &&
				op.kind === 'retain' &&
				op.target?.driverId === deployment.driverId &&
				op.target.version === fetching
		)
	);
	// The finished download adds a downloaded release, which makes it an update target.
	$effect(() => {
		if (downloadDone) void client.invalidateQueries({ queryKey: catalogKeys.retained() });
	});
	$effect(() => {
		const wanted = fetching;
		if (wanted && targets.some((target) => target.version === wanted)) {
			untrack(() => {
				version = wanted;
				fetching = undefined;
				acquisitions.clear();
				if (fixedVersion === wanted && !changeSettings) {
					step = 'review';
					void runPreview();
				}
			});
		}
	});

	function download() {
		if (!published) return;
		fetching = published;
		void acquisitions.start({ driverId: deployment.driverId, version: published });
	}

	/**
	 * Choosing a version or configuration, reviewing Nomad's plan for a change to what runs, or
	 * confirming a start, stop or restart, which do not change it and need no plan.
	 */
	let step = $state<'choose' | 'review' | 'confirm'>('review');
	let version = $state<string | undefined>();
	let revision = $state(0);
	let deviceRevision = $state<number>();
	let preview = $state<Preview | null>(null);
	let problem = $state<ActionProblem | null>(null);
	let previewing = $state(false);
	let applying = $state(false);
	let originalStopped = $state(false);
	let replicasStopped = $state(false);
	/** Update with settings edited for the target version, instead of the current ones. */
	let changeSettings = $state(false);
	let values = $state<SettingValues>({});
	let settingsAttempted = $state(false);
	// Only the answer to the latest preview request is shown.
	let request = 0;

	// The target version's form, resolved for this device and the target it was staged with.
	const settingsForm = createQuery(() => ({
		queryKey: ['deployments', 'update-form', deployment.nodeId, version, deployment.inheritsSite],
		queryFn: () =>
			deployForm(
				api,
				{ driverId: deployment.driverId, version: version ?? deployment.version },
				{
					inheritSite: deployment.inheritsSite,
					nodeId: deployment.nodeId,
					settings: deployment.settings
				}
			),
		enabled: open && action === 'update' && changeSettings && version !== undefined
	}));
	// Start from the current settings each time another version's form arrives.
	$effect(() => {
		const data = settingsForm.data;
		if (data) untrack(() => (values = initialValues(data, deployment.settings)));
	});
	const reportedSettings = $derived(
		problem?.kind === 'settings'
			? problem.fields
			: (settingsForm.data?.validation.errors.filter((error) => error.code !== 'unknown_input') ??
					[])
	);
	const settingProblems = $derived(
		settingsForm.data ? fieldProblems(settingsForm.data, values, reportedSettings) : new Map()
	);

	$effect(() => {
		if (open) untrack(begin);
	});

	function begin() {
		directUpdate = false;
		fetching = undefined;
		acquisitions.clear();
		preview = problem = null;
		originalStopped = applying = changeSettings = settingsAttempted = false;
		revision = deployment.revision;
		deviceRevision = deployment.deviceRevision;
		if (action === 'update' && configure) {
			step = 'choose';
			version = deployment.version;
			changeSettings = true;
		} else if (action === 'update' && fixedVersion) {
			version = fixedVersion;
			if (targets.some((target) => target.version === fixedVersion)) {
				step = 'review';
				void runPreview();
			} else {
				// Not downloaded yet: the choose step shows only the download.
				step = 'choose';
			}
		} else if (action === 'update') {
			step = 'choose';
			version = (targets.find((target) => target.newer) ?? targets[0])?.version;
		} else if (action === 'rollback') {
			step = 'review';
			void runPreview();
		} else {
			step = 'confirm';
		}
	}

	const name = $derived(deviceName(deployment));
	const configuring = $derived(action === 'update' && configure);
	const needsConfirmation = $derived(action === 'start' && deployment.requiresOriginalStopped);
	const targetVersion = $derived(
		action === 'update'
			? (version ?? deployment.version)
			: action === 'rollback'
				? (deployment.previousVersion ?? deployment.version)
				: deployment.version
	);
	const blockedByPlacement = $derived(preview?.requested === 'running' && !preview.schedulable);
	const settled = $derived(problem?.kind === 'conflict' || problem?.kind === 'uncertain');
	const canSubmit = $derived(
		(step === 'confirm' || (preview !== null && !blockedByPlacement)) &&
			!settled &&
			(!needsConfirmation || originalStopped) &&
			(!preview?.requiresExitConfirmation || replicasStopped)
	);
	const imageChanged = $derived(
		preview !== null && imageDigest(preview.image) !== imageDigest(deployment.image)
	);

	const titles: Record<LifecycleAction, (input: { name: string }) => string> = {
		start: m.action_title_start,
		stop: m.action_title_stop,
		restart: m.action_title_restart,
		update: m.action_title_update,
		rollback: m.action_title_rollback
	};

	function input(): ActionInput {
		return {
			nodeId: deployment.nodeId,
			revision,
			deviceRevision,
			version: action === 'update' ? version : undefined,
			strategy: directUpdate ? 'direct' : undefined,
			settings:
				action === 'update' && changeSettings && settingsForm.data
					? settingsFromValues(settingsForm.data, values)
					: undefined,
			originalStopped: needsConfirmation ? originalStopped : undefined,
			replicasStopped: preview?.requiresExitConfirmation && replicasStopped
		};
	}

	async function runPreview() {
		replicasStopped = false;
		const id = ++request;
		previewing = true;
		preview = problem = null;
		try {
			const result = await previewAction(api, action, input());
			if (id === request) preview = result;
		} catch (error) {
			if (id === request) problem = actionProblem(error, 'preview');
		} finally {
			if (id === request) previewing = false;
		}
	}

	function review(event: SubmitEvent) {
		event.preventDefault();
		if (!version) return;
		if (changeSettings) {
			settingsAttempted = true;
			// Problems the manager reported are rechecked by the preview itself.
			if (!settingsForm.data || fieldProblems(settingsForm.data, values).size) return;
		}
		step = 'review';
		void runPreview();
	}

	/** Back to choosing; after a settings refusal, straight to the settings it needs. */
	function back() {
		// With a fixed version there is no list to go back to, only its configuration.
		if (problem?.kind === 'settings' || fixedVersion) {
			changeSettings = settingsAttempted = true;
		}
		step = 'choose';
	}

	/** After a conflict: take the current state, and plan against it where a plan is shown. */
	async function reviewCurrent() {
		previewing = true;
		await onReload();
		revision = deployment.revision;
		deviceRevision = deployment.deviceRevision;
		if (step === 'review') {
			await runPreview();
		} else {
			problem = null;
			previewing = false;
		}
	}

	async function closeAndReload() {
		open = false;
		await onReload();
	}

	async function apply() {
		applying = true;
		problem = null;
		try {
			const submission = await applyAction(api, action, input());
			open = false;
			onApplied({ action, submission, version: targetVersion });
		} catch (error) {
			problem = actionProblem(error, 'apply');
		} finally {
			applying = false;
		}
	}
</script>

{#snippet change(from: string, to: string)}
	{#if from === to}
		<span>{to}</span>
		<span class="unchanged">{m.preview_unchanged()}</span>
	{:else}
		<span>{from}</span>
		<ArrowRight size={14} aria-hidden="true" />
		<span class="visually-hidden">{m.preview_changes_to()}</span>
		<span class="changed">{to}</span>
	{/if}
{/snippet}

<Dialog
	bind:open
	title={configuring ? m.configure_title({ name }) : titles[action]({ name })}
	description={step === 'confirm' ? undefined : m.preview_description()}
	width="md"
>
	{#if step === 'choose'}
		<form id={formId} class="stack" onsubmit={review}>
			{#if configuring || fixedVersion}
				<!-- The version is already chosen; only the configuration or a download remains. -->
			{:else if targets.length}
				<fieldset class="versions">
					<legend>{m.update_choose_legend({ driver: deployment.driverId })}</legend>
					{#each targets as target (target.version)}
						<label class="option">
							<input type="radio" name="version" value={target.version} bind:group={version} />
							<span class="mono">{target.label}</span>
							{#if target.newer}
								<Badge tone="accent">{m.update_newer()}</Badge>
							{:else if target.older}
								<Badge>{m.update_older()}</Badge>
							{/if}
							{#if target.origin === 'customer'}<Badge>{m.update_customer_build()}</Badge>{/if}
						</label>
					{/each}
				</fieldset>
			{:else if !published}
				<p class="note">{m.update_none_body({ driver: deployment.driverId })}</p>
			{/if}
			{#if published && !configuring}
				{@const outcome = acquisitions.outcome}
				<div
					class="download"
					data-tone={acquisitions.problem || outcome?.tone === 'fail' ? 'fail' : undefined}
				>
					<div class="download-text">
						<span class="download-title">{m.update_published_title({ version: published })}</span>
						<span class="note">
							{#if acquisitions.problem}
								{acquisitions.problem}
							{:else if outcome && outcome.tone !== 'info'}
								{outcome.title}
							{:else if downloadRunning || fetching}
								{m.update_published_downloading({ version: published })}
							{:else}
								{m.update_published_download_body()}
							{/if}
						</span>
					</div>
					<Button
						size="sm"
						icon={Download}
						busy={acquisitions.submitting || downloadRunning || !!fetching}
						onclick={download}
					>
						{m.update_download({ version: published })}
					</Button>
				</div>
			{/if}
			{#if targets.length && !configuring && !fixedVersion}
				<Checkbox bind:checked={changeSettings} hint={m.update_change_configuration_hint()}>
					{m.update_change_configuration()}
				</Checkbox>
			{/if}
			{#if changeSettings && version}
				{#if settingsForm.error}
					<Callout tone="fail" title={m.stage_form_error()} live>
						{settingsForm.error.message}
					</Callout>
				{:else if !settingsForm.data}
					<Loading label={m.stage_form_loading()} />
				{:else}
					<fieldset class="settings">
						<legend>
							{configuring
								? m.configure_legend({ version: labelVersion(version) })
								: m.update_configuration_legend({ version: labelVersion(version) })}
						</legend>
						{#if problem?.kind === 'settings'}
							<Callout tone="fail" title={problem.message} live />
						{/if}
						<ConfigurationFields
							form={settingsForm.data}
							bind:values
							problems={settingProblems}
							showProblems={settingsAttempted}
							variable={`nomad/jobs/driverhub-${deployment.nodeId}`}
						/>
					</fieldset>
				{/if}
			{/if}
		</form>
	{:else}
		<div class="stack">
			{#if preview?.requiresExitConfirmation}
				<Checkbox bind:checked={replicasStopped}>{m.confirm_replicas_stopped()}</Checkbox>
			{/if}
			{#if step === 'review' && action === 'update' && deployment.replicaCount === undefined && deployment.requested === 'running' && targetVersion !== deployment.version}
				<label>
					<input
						type="checkbox"
						bind:checked={directUpdate}
						disabled={applying}
						onchange={(event) => {
							directUpdate = event.currentTarget.checked;
							void runPreview();
						}}
					/>
					{m.update_without_prewarm()}
				</label>
				<p class="note">{m.update_prewarm_explanation()}</p>
			{/if}
			{#if step === 'confirm'}
				{#if action === 'stop'}
					<p class="note">{m.confirm_stop()}</p>
				{:else if action === 'restart'}
					<p class="note">{m.confirm_restart()}</p>
				{:else if needsConfirmation}
					<Callout tone="warn" title={m.consequence_migration_title()}>
						{m.consequence_migration_body()}
					</Callout>
					<Checkbox bind:checked={originalStopped}>{m.confirm_original_stopped()}</Checkbox>
				{:else}
					<p class="note">{m.confirm_start()}</p>
				{/if}
			{:else if previewing}
				<Loading label={m.preview_loading()} />
			{:else if preview}
				<Facts>
					<dt>{m.preview_version()}</dt>
					<dd class="mono">
						{@render change(labelVersion(deployment.version), labelVersion(targetVersion))}
					</dd>
					<dt>{m.preview_requested()}</dt>
					<dd>
						{@render change(
							deployment.requested === 'running' ? m.requested_running() : m.requested_stopped(),
							preview.requested === 'running' ? m.requested_running() : m.requested_stopped()
						)}
					</dd>
					<dt>{m.preview_image()}</dt>
					<dd class="mono">
						{#if imageChanged}
							{@render change(
								shortDigest(imageDigest(deployment.image)),
								shortDigest(imageDigest(preview.image))
							)}
						{:else}
							<span>{shortDigest(imageDigest(preview.image))}</span>
							<span class="unchanged">{m.preview_unchanged()}</span>
						{/if}
					</dd>
					{#if preview.requested === 'running'}
						<dt>{m.preview_placement()}</dt>
						<dd>
							{#if preview.schedulable}
								<span class="ok">{m.preview_schedulable()}</span>
							{:else}
								<span class="fail">{m.preview_not_schedulable()}</span>
							{/if}
						</dd>
					{/if}
				</Facts>

				{#if preview.placementFailures.length}
					<Callout tone="fail" title={m.preview_placement_failures()}>
						<PlacementFailures failures={preview.placementFailures} />
					</Callout>
				{/if}
			{/if}

			{#if problem}
				<Callout
					tone={problem.kind === 'conflict' || problem.kind === 'uncertain' ? 'warn' : 'fail'}
					title={problem.message}
					live
				>
					{#if problem.kind === 'settings' && problem.fields.length}
						<ul class="fields">
							{#each problem.fields as field (field.field)}
								<li><code>{field.field}</code> {settingsErrorText(field.code)}</li>
							{/each}
						</ul>
						<p>{m.action_problem_configuration_next()}</p>
					{:else if problem.kind === 'placement' && problem.failures.length}
						<PlacementFailures failures={problem.failures} />
					{/if}
				</Callout>
			{/if}
		</div>
	{/if}

	{#snippet footer()}
		{#if step === 'choose'}
			<Button variant="ghost" onclick={() => (open = false)}>{m.common_cancel()}</Button>
			<Button
				variant="primary"
				type="submit"
				form={formId}
				disabled={!version || !(configuring || targets.some((t) => t.version === version))}
			>
				{configuring ? m.configure_preview() : m.update_preview()}
			</Button>
		{:else}
			{#if action === 'update'}
				<Button variant="ghost" class="back" onclick={back}>
					{problem?.kind === 'settings' || fixedVersion
						? m.update_fix_configuration()
						: m.common_back()}
				</Button>
			{/if}
			<Button variant="ghost" onclick={() => (open = false)}>{m.common_cancel()}</Button>
			{#if problem?.kind === 'conflict'}
				<Button variant="primary" onclick={reviewCurrent} busy={previewing}>
					{m.action_review_current()}
				</Button>
			{:else if problem?.kind === 'uncertain'}
				<Button variant="primary" onclick={closeAndReload}>{m.action_close_reload()}</Button>
			{:else if step === 'review' && !preview && problem?.kind === 'other' && !previewing}
				<Button onclick={runPreview}>{m.preview_again()}</Button>
			{:else if step === 'confirm' || preview || previewing}
				<Button
					variant={action === 'stop' ? 'danger' : 'primary'}
					disabled={!canSubmit}
					busy={applying}
					onclick={apply}
				>
					{action === 'start'
						? m.action_start()
						: action === 'stop'
							? m.action_stop()
							: action === 'restart'
								? m.action_restart()
								: configuring
									? m.configure_apply()
									: action === 'update'
										? m.action_apply_update({ version: labelVersion(targetVersion) })
										: m.action_apply_rollback({ version: labelVersion(targetVersion) })}
				</Button>
			{/if}
		{/if}
	{/snippet}
</Dialog>

<style>
	.stack {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.settings {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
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

	.versions {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		border: 0;
	}

	legend {
		margin-bottom: var(--space-2);
		font-weight: var(--weight-semibold);
	}

	.option {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3);
		border-radius: var(--radius-md);
		box-shadow: inset 0 0 0 1px var(--border-strong);
		cursor: pointer;
	}

	.option:has(input:checked) {
		background: var(--accent-soft);
		box-shadow: inset 0 0 0 1px var(--accent);
	}

	.option input {
		margin: 0;
		accent-color: var(--accent);
	}

	.option:has(input:focus-visible) {
		box-shadow:
			inset 0 0 0 1px var(--accent),
			0 0 0 3px var(--accent-soft);
	}

	.option input:focus-visible {
		outline: none;
	}

	.note {
		color: var(--text-2);
		font-size: var(--text-sm);
	}

	.download {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3);
		border-radius: var(--radius-md);
		box-shadow: inset 0 0 0 1px var(--border-strong);
	}

	.download[data-tone='fail'] {
		box-shadow: inset 0 0 0 1px var(--fail);
	}

	.download-text {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.download-title {
		font-weight: var(--weight-semibold);
	}

	.unchanged {
		color: var(--text-3);
		font-family: var(--font-sans);
		font-size: var(--text-sm);
	}

	.changed {
		font-weight: var(--weight-semibold);
	}

	.ok {
		color: var(--ok);
		font-weight: var(--weight-semibold);
	}

	.fail {
		color: var(--fail);
		font-weight: var(--weight-semibold);
	}

	.fields {
		margin: var(--space-1) 0 var(--space-2);
		padding-left: var(--space-5);
	}

	:global(.dialog-footer .back) {
		margin-right: auto;
	}
</style>
