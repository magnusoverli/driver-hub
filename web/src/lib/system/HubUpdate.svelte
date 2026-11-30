<script lang="ts">
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { getApi } from '#lib/api/context.js';
	import { unwrap } from '#lib/api/client.js';
	import { isApiError, NETWORK_ERROR } from '#lib/api/errors.js';
	import { getSession } from '#lib/session/session.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import Callout from '#lib/ui/Callout.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Dialog from '#lib/ui/Dialog.svelte';
	import ReleaseNotes from './ReleaseNotes.svelte';

	let { about = false }: { about?: boolean } = $props();
	const api = getApi(),
		client = useQueryClient(),
		session = getSession();
	const key = $derived(['hub-updates', session.operator?.username]);
	const active = (phase?: string) =>
		['downloading', 'restarting', 'verifying', 'rollingBack'].includes(phase ?? '');
	let watching = $state(false),
		dialog = $state(false),
		busy = $state(false),
		problem = $state('');
	let reviewed = $state('');
	const installCommand =
		'curl -fLO https://github.com/magnusoverli/driver-hub/releases/latest/download/install-updater.py && python3 install-updater.py';
	const watchKey = $derived(`hub-update:${session.operator?.username}`);
	$effect(() => {
		const saved = sessionStorage.getItem(watchKey);
		if (saved) reviewed = saved;
	});
	const status = createQuery(() => ({
		queryKey: key,
		queryFn: () => unwrap(api.GET('/hub-updates')),
		retry: false,
		staleTime: 15000,
		refetchInterval: (q) => (watching || active(q.state.data?.operation?.phase) ? 2000 : 300000)
	}));
	const data = $derived(status.data),
		release = $derived(data?.candidate),
		op = $derived(data?.operation);
	const visible = $derived(release && (about || data?.ignored !== release.version));
	const pending = $derived(active(op?.phase));
	const verified = $derived(op?.phase === 'succeeded' && op.version === data?.installed);
	/** This page still runs the previous release's frontend, so it has to reload. */
	const frontend = import.meta.env.VITE_DRIVER_HUB_VERSION as string | undefined;
	const needsReload = $derived(verified && !!frontend && frontend !== data?.installed);
	// A verified update needs no notice once this page runs it: forget that this tab started it.
	$effect(() => {
		if (verified && !needsReload && reviewed === op?.version) {
			sessionStorage.removeItem(watchKey);
			reviewed = '';
		}
	});
	const phases: Record<string, () => string> = {
		downloading: m.update_pulling,
		restarting: m.update_restarting,
		verifying: m.update_verifying,
		rollingBack: m.update_rolling_back,
		rolledBack: m.update_rolled_back,
		recoveryRequired: m.update_recovery,
		failed: m.update_failed,
		succeeded: m.update_ready_to_reload
	};
	// About owns the persistent release notes and update controls. Elsewhere, announce
	// a new release or operation phase just once, rather than on every poll/navigation.
	let announced: string | undefined;
	$effect(() => {
		if (about) return;
		const operation =
			op &&
			(pending || (reviewed === op.version && op.phase !== 'idle' && (!verified || needsReload)));
		const title =
			operation && op
				? `${phases[op.phase]?.() ?? m.update_unavailable()} · ${op.version}`
				: visible && release
					? m.update_available({ version: release.version })
					: undefined;
		if (title === announced) return;
		announced = title;
		if (!title || page.route.id === '/(app)/about') return;
		const show =
			operation && ['failed', 'rolledBack', 'recoveryRequired'].includes(op?.phase ?? '')
				? toast.warning
				: toast.info;
		show(title, {
			id: 'hub-update',
			description: operation ? op?.message : undefined,
			action: { label: m.nav_about(), onClick: () => void goto(resolve('/(app)/about')) }
		});
	});
	async function act(action: 'ignore' | 'start' | 'check' | 'enable') {
		busy = true;
		problem = '';
		const params = { header: { 'X-Driver-Hub-Request': '1' as const } };
		try {
			if (action === 'enable')
				client.setQueryData(key, await unwrap(api.POST('/hub-updates/enable', { params })));
			else if (action === 'check')
				client.setQueryData(key, await unwrap(api.POST('/hub-updates/check', { params })));
			else {
				const version = action === 'start' ? reviewed : release?.version;
				if (!version) return;
				if (action === 'start') {
					watching = true;
					sessionStorage.setItem(watchKey, version);
				}
				await unwrap(
					api.POST(action === 'start' ? '/hub-updates/start' : '/hub-updates/ignore', {
						body: { version },
						params
					})
				);
				dialog = false;
				await status.refetch();
			}
		} catch (e) {
			if (action === 'start' && isApiError(e, NETWORK_ERROR)) {
				// The host may already have accepted the update. Observe, never replay.
				dialog = false;
				void status.refetch();
				return;
			}
			watching = false;
			problem = e instanceof Error ? e.message : m.update_unavailable();
		} finally {
			busy = false;
		}
	}
	$effect(() => {
		if (watching && !status.isFetching && status.isSuccess && !active(op?.phase)) watching = false;
	});
</script>

{#if about}
	{#if watching && status.error && !pending}
		<Callout live>{m.update_reconnecting()}</Callout>
	{/if}
	{#if op && (pending || ((about || reviewed === op.version) && op.phase !== 'idle' && (op.phase !== 'succeeded' || needsReload)))}
		<Callout
			title={`${phases[op.phase]?.() ?? m.update_unavailable()} · ${op.version}`}
			tone={op?.phase === 'succeeded' ? 'ok' : pending ? 'info' : 'warn'}
			live
		>
			{#if status.error && pending}{m.update_reconnecting()}{:else if op?.message}{op.message}{/if}
			{#if needsReload}
				<Button size="sm" onclick={() => window.location.reload()}>{m.update_reload()}</Button>
			{/if}
		</Callout>
	{/if}
	{#if problem}<Callout tone="warn" live>{problem}</Callout>{/if}
	{#if data && (about || visible) && !pending}
		{#if data.updater === 'available'}
			<Callout title={m.update_setup_title()}>
				<p>{m.update_setup_hint()}</p>
				<Button size="sm" {busy} onclick={() => act('enable')}>{m.update_enable()}</Button>
			</Callout>
		{:else if data.updater === 'unreachable'}
			<Callout tone="warn" title={m.update_helper_unreachable()}>
				{m.update_helper_check()}
			</Callout>
		{:else if data.updater === 'manual'}
			<Callout title={m.update_manual_title()}>
				<details>
					<summary>{m.update_setup_guide()}</summary>
					<p>{m.update_setup_reenable()}</p>
					<p>{m.update_setup_existing()}</p>
					<pre><code>{installCommand}</code></pre>
					<a
						href="https://github.com/magnusoverli/driver-hub/blob/main/OPERATIONS.md#managed-updates-from-about"
					>
						{m.update_setup_docs()}
					</a>
				</details>
			</Callout>
		{:else if about && data.managed}
			<p>{m.update_enabled()}</p>
		{/if}
	{/if}
	{#if visible && release && !pending}
		<Callout title={m.update_available({ version: release.version })}>
			<details>
				<summary>{m.update_whats_new({ version: release.version })}</summary><ReleaseNotes
					text={release.notes || m.update_no_notes()}
				/>
			</details>
			{#if data?.checkError}<p>{m.update_unavailable()}</p>
			{:else if release.readiness === 'publishing'}<p>{m.update_publishing()}</p>
			{:else if release.readiness === 'manual'}<p>{m.update_manual()}</p>{/if}
			<div class="actions">
				{#if data?.ignored !== release.version}<Button
						size="sm"
						disabled={busy}
						onclick={() => act('ignore')}
					>
						{m.update_ignore()}
					</Button>{/if}
				{#if data?.managed}<Button
						size="sm"
						variant="primary"
						disabled={busy ||
							data?.checkError ||
							!data?.managed ||
							release.readiness !== 'ready' ||
							op?.phase === 'recoveryRequired'}
						onclick={() => {
							reviewed = release.version;
							dialog = true;
						}}
					>
						{m.update_button()}
					</Button>{/if}
			</div>
		</Callout>
	{/if}
	{#if about && !pending}
		<div class="actions">
			{#if status.error || data?.checkError}{m.update_unavailable()}
			{:else if data?.installed === 'development'}{m.about_local()}
			{:else if data?.checked && !release}{m.update_current()}{/if}
			<Button size="sm" {busy} onclick={() => act('check')}>{m.update_check()}</Button>
		</div>
	{/if}
	<Dialog
		bind:open={dialog}
		title={m.update_confirm({ version: reviewed })}
		description={m.update_interruption()}
	>
		{#if problem}<Callout tone="warn" live>{problem}</Callout>{/if}
		{#snippet footer()}
			<Button variant="ghost" disabled={busy} onclick={() => (dialog = false)}>
				{m.common_cancel()}
			</Button>
			<Button variant="primary" {busy} onclick={() => act('start')}>{m.update_button()}</Button>
		{/snippet}
	</Dialog>
{/if}

<style>
	.actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
		margin-block: var(--space-2);
	}
	summary {
		cursor: pointer;
		font-weight: var(--weight-semibold);
		padding-block: var(--space-2);
	}
	pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
</style>
