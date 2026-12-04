<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { untrack } from 'svelte';
	import { useQueryClient } from '@tanstack/svelte-query';
	import { getApi } from '#lib/api/context.js';
	import { deploymentKeys } from '#lib/deployments/queries.js';
	import { m } from '#lib/paraglide/messages.js';
	import { systemKeys } from '#lib/system/queries.js';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import DetailSection from '#lib/ui/DetailSection.svelte';
	import Checkbox from '#lib/ui/Checkbox.svelte';
	import TextField from '#lib/ui/TextField.svelte';
	import { siteProblem, type SiteProblem } from './problems';
	import {
		configureDeployment,
		deploymentInput,
		nomadUiOrigin,
		revisionFor,
		siteKeys,
		type Site
	} from './settings';

	type Props = {
		/** The current site settings. */
		site: Site;
		/** Fetches the site settings again, after a conflicting change. */
		reload: () => Promise<Site | undefined>;
	};

	let { site, reload }: Props = $props();

	const api = getApi();
	const queryClient = useQueryClient();

	let uiOrigin = $state('');
	let customUi = $state(false);
	let sharedWriters = $state(false);
	/** The settings the form was filled from, to detect changes made meanwhile. */
	let basis = $state<Site | null>(null);
	let attempted = $state(false);
	let busy = $state(false);
	let problem = $state<SiteProblem | null>(null);

	function fill(settings: Site) {
		uiOrigin = settings.deployment.nomadUiOrigin ?? '';
		customUi = Boolean(uiOrigin);
		sharedWriters = settings.deployment.sharedWriters;
		basis = settings;
		attempted = false;
	}

	$effect(() => {
		if (basis === null) untrack(() => fill(site));
	});

	const uiOriginError = $derived(
		attempted && customUi && !nomadUiOrigin(uiOrigin) ? m.nomad_error_ui_origin() : null
	);
	const changed = $derived(
		basis !== null &&
			(sharedWriters !== basis.deployment.sharedWriters ||
				customUi !== Boolean(basis.deployment.nomadUiOrigin) ||
				(customUi && uiOrigin.trim() !== basis.deployment.nomadUiOrigin))
	);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		attempted = true;
		problem = null;
		if (customUi && !nomadUiOrigin(uiOrigin)) return;
		if (!basis || !changed) return;
		busy = true;
		try {
			const result = await configureDeployment(
				api,
				deploymentInput(revisionFor(basis, site, 'deployment'), {
					nomadUiOrigin: customUi ? uiOrigin : '',
					sharedWriters
				})
			);
			queryClient.setQueryData(siteKeys.settings(), result);
			fill(result);
			toast.success(m.nomad_jobs_saved());
			void queryClient.invalidateQueries({ queryKey: systemKeys.all });
			void queryClient.invalidateQueries({ queryKey: deploymentKeys.all });
		} catch (error) {
			problem = siteProblem(error);
			if (problem.kind === 'conflict') {
				const fresh = await reload();
				if (fresh) fill(fresh);
			}
		} finally {
			busy = false;
		}
	}
</script>

<DetailSection title={m.nomad_jobs_title()}>
	<form class="form" onsubmit={submit} novalidate>
		{#if problem}
			<Callout tone={problem.kind === 'conflict' ? 'warn' : 'fail'} live>
				{problem.message}
			</Callout>
		{/if}
		<Checkbox bind:checked={customUi} hint={m.nomad_ui_default_hint()}>
			{m.nomad_ui_override()}
		</Checkbox>
		{#if customUi}
			<TextField
				label={m.nomad_ui_origin()}
				bind:value={uiOrigin}
				placeholder="https://nomad.site.example"
				autocomplete="off"
				spellcheck={false}
				hint={m.nomad_ui_origin_hint()}
				error={uiOriginError}
			/>
		{/if}
		<Checkbox bind:checked={sharedWriters} hint={m.nomad_shared_writers_hint()}>
			{m.nomad_shared_writers()}
		</Checkbox>
		<div class="submit">
			<Button variant="primary" type="submit" {busy} disabled={!changed}>
				{m.nomad_jobs_submit()}
			</Button>
			<span class="note">{m.nomad_jobs_note()}</span>
		</div>
	</form>
</DetailSection>

<style>
	.form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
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
