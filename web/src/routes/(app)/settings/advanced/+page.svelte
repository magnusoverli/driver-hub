<script lang="ts">
	import { untrack } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { getApi } from '#lib/api/context.js';
	import { ApiError } from '#lib/api/errors.js';
	import { m } from '#lib/paraglide/messages.js';
	import {
		environmentLabel,
		environmentSource,
		environmentValue
	} from '#lib/site/environment-labels.js';
	import { siteProblem, type SiteProblem } from '#lib/site/problems.js';
	import {
		configureManager,
		environmentQuery,
		revisionFor,
		siteKeys,
		siteQuery,
		type Site
	} from '#lib/site/settings.js';
	import { systemKeys } from '#lib/system/queries.js';
	import Badge from '#lib/ui/Badge.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import DetailSection from '#lib/ui/DetailSection.svelte';
	import DetailTabs from '#lib/ui/DetailTabs.svelte';
	import Facts from '#lib/ui/Facts.svelte';
	import HelpTip from '#lib/ui/HelpTip.svelte';
	import Card from '#lib/ui/Card.svelte';
	import Checkbox from '#lib/ui/Checkbox.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import Table from '#lib/ui/Table.svelte';

	const api = getApi();
	let tab = $state<string>();
	const queryClient = useQueryClient();
	const site = createQuery(() => siteQuery(api));
	const environment = createQuery(() => environmentQuery(api));

	let buildsEnabled = $state(false);
	let timings = $state(false);
	let basis = $state<Site | null>(null);
	let busy = $state(false);
	let problem = $state<SiteProblem | null>(null);
	let saved = $state(false);

	function fill(settings: Site) {
		buildsEnabled = settings.manager.buildsEnabled;
		timings = settings.manager.timings;
		basis = settings;
	}

	$effect(() => {
		const settings = site.data;
		if (settings && basis === null) untrack(() => fill(settings));
	});

	// Builds cannot be turned on where the manager cannot run them, but can always be turned off.
	const buildsLocked = $derived(
		site.data ? !site.data.manager.buildsAvailable && !buildsEnabled : true
	);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		problem = null;
		saved = false;
		if (!basis || !site.data) return;
		busy = true;
		try {
			const result = await configureManager(api, {
				revision: revisionFor(basis, site.data, 'manager'),
				buildsEnabled,
				timings
			});
			queryClient.setQueryData(siteKeys.settings(), result);
			fill(result);
			saved = true;
			void queryClient.invalidateQueries({ queryKey: systemKeys.all });
		} catch (error) {
			problem =
				error instanceof ApiError && error.code === 'builds_unavailable'
					? { kind: 'other', message: m.manager_error_builds_unavailable() }
					: siteProblem(error);
			if (problem.kind === 'conflict') {
				const fresh = await site.refetch();
				if (fresh.data) fill(fresh.data);
			}
		} finally {
			busy = false;
		}
	}
</script>

<PageHeader title={m.nav_settings()}>
	{#snippet actions()}
		{#if tab !== 'configuration'}
			<Button onclick={() => (tab = 'configuration')}>{m.environment_edit()}</Button>
		{/if}
	{/snippet}
</PageHeader>

{#if site.error}
	<Callout tone="fail" title={m.site_error_title()} live>{site.error.message}</Callout>
{:else if !site.data}
	<Card><Loading label={m.site_loading()} /></Card>
{:else}
	{@const manager = site.data.manager}
	<DetailTabs
		bind:value={tab}
		label={m.nav_settings()}
		tabs={[
			{ value: 'overview', label: m.device_tab_overview(), panel: overviewPanel },
			{
				value: 'startup',
				label: m.manager_environment_title(),
				count: environment.data?.length,
				panel: startupPanel
			},
			{ value: 'configuration', label: m.environment_configuration(), panel: configurationPanel }
		]}
	/>

	{#snippet overviewPanel()}
		<div class="panel">
			<DetailSection title={m.manager_features_title()}>
				<Facts>
					<dt>{m.manager_builds()}</dt>
					<dd>
						{#if !manager.buildsAvailable}
							{m.settings_unavailable()}
						{:else}
							{manager.buildsEnabled ? m.settings_on() : m.settings_off()}
						{/if}
					</dd>
					<dt>{m.manager_timings()}</dt>
					<dd>{manager.timings ? m.settings_on() : m.settings_off()}</dd>
				</Facts>
			</DetailSection>
		</div>
	{/snippet}

	{#snippet startupPanel()}
		{#if environment.error}
			<div class="inset">
				<Callout tone="fail" title={m.manager_environment_error()} live>
					{environment.error.message}
				</Callout>
			</div>
		{:else if !environment.data}
			<Loading label={m.manager_environment_loading()} />
		{:else}
			<div class="bar">
				<span>{m.manager_environment_description()}</span>
				<HelpTip label={m.manager_environment_title()} help={m.manager_environment_how()} />
			</div>
			<Table label={m.manager_environment_label()}>
				<thead>
					<tr>
						<th scope="col">{m.manager_environment_setting()}</th>
						<th scope="col">{m.manager_environment_value()}</th>
						<th scope="col">{m.manager_environment_source()}</th>
					</tr>
				</thead>
				<tbody>
					{#each environment.data as setting (setting.name)}
						{@const value = environmentValue(setting)}
						<tr>
							<td>
								<span class="setting">{environmentLabel(setting.name)}</span>
								<code class="variable">{setting.name}</code>
							</td>
							<td>
								{#if value === null}{m.manager_source_unset()}
								{:else if setting.secret}{value}
								{:else}<code class="value">{value}</code>{/if}
							</td>
							<td>
								{#if setting.source === 'environment'}
									<Badge tone="accent">{environmentSource(setting)}</Badge>
								{:else}
									{environmentSource(setting)}
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</Table>
		{/if}
	{/snippet}

	{#snippet configurationPanel()}
		<div class="panel">
			<DetailSection title={m.manager_features_title()}>
				<form class="form" onsubmit={submit} novalidate>
					{#if saved}<Callout tone="ok" title={m.manager_saved()} live />{/if}
					{#if problem}
						<Callout tone={problem.kind === 'conflict' ? 'warn' : 'fail'} live>
							{problem.message}
						</Callout>
					{/if}
					<Checkbox
						bind:checked={buildsEnabled}
						disabled={buildsLocked}
						hint={manager.buildsAvailable
							? m.manager_builds_hint()
							: m.manager_builds_unavailable()}
					>
						{m.manager_builds()}
					</Checkbox>
					<Checkbox bind:checked={timings} hint={m.manager_timings_hint()}>
						{m.manager_timings()}
					</Checkbox>
					<div class="submit">
						<Button variant="primary" type="submit" {busy}>{m.manager_submit()}</Button>
					</div>
				</form>
			</DetailSection>
		</div>
	{/snippet}
{/if}

<style>
	.panel {
		max-width: 52rem;
		padding: var(--space-4) 0 var(--space-5);
	}

	.form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.submit {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.bar {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--border);
		color: var(--text-2);
		font-size: var(--text-sm);
	}

	.setting {
		display: block;
		font-weight: var(--weight-semibold);
	}

	.variable,
	.value {
		font-family: var(--font-mono);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	.variable {
		color: var(--text-2);
	}

	.inset {
		padding: var(--space-3) var(--space-4);
	}
</style>
