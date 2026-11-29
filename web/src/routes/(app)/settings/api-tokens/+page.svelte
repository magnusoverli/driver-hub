<script lang="ts">
	import KeyRound from '@lucide/svelte/icons/key-round';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { getApi } from '#lib/api/context.js';
	import { errorMessage } from '#lib/api/messages.js';
	import CreateTokenDialog from '#lib/api-tokens/CreateTokenDialog.svelte';
	import {
		apiTokenKeys,
		apiTokensQuery,
		deleteApiToken,
		sortTokens,
		type ApiToken
	} from '#lib/api-tokens/tokens.js';
	import { m } from '#lib/paraglide/messages.js';
	import { roleLabel } from '#lib/shell/role-labels.js';
	import { environmentQuery } from '#lib/site/settings.js';
	import { formatTimestamp } from '#lib/time/format.js';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import Card from '#lib/ui/Card.svelte';
	import ConfirmDialog from '#lib/ui/ConfirmDialog.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import IconButton from '#lib/ui/IconButton.svelte';
	import HelpTip from '#lib/ui/HelpTip.svelte';
	import ListToolbar from '#lib/ui/ListToolbar.svelte';
	import Loading from '#lib/ui/Loading.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import Table from '#lib/ui/Table.svelte';

	const api = getApi();
	const queryClient = useQueryClient();
	const tokens = createQuery(() => apiTokensQuery(api));
	const environment = createQuery(() => environmentQuery(api));
	const sorted = $derived(sortTokens(tokens.data ?? []));
	const FILTERS = ['all', 'admin', 'viewer'] as const;
	type Filter = (typeof FILTERS)[number];
	let search = $state('');
	let filter = $state<Filter>('all');
	const matches = (token: ApiToken, value: Filter) => value === 'all' || token.role === value;
	const visible = $derived(
		sorted.filter(
			(token) =>
				matches(token, filter) &&
				token.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
		)
	);
	const filters = $derived(
		FILTERS.map((value) => ({
			value,
			label:
				value === 'all'
					? m.activity_filter_all()
					: value === 'admin'
						? m.users_filter_admins()
						: m.users_filter_viewers(),
			count: sorted.filter((token) => matches(token, value)).length
		}))
	);
	const emergencyToken = $derived(
		environment.data?.some(
			(setting) => setting.name === 'DRIVER_HUB_ADMIN_TOKEN' && setting.source === 'environment'
		) ?? false
	);

	let createOpen = $state(false);
	let notice = $state<string | null>(null);

	let deleting = $state<ApiToken | null>(null);
	let deleteOpen = $state(false);
	let deleteBusy = $state(false);
	let deleteProblem = $state<string | null>(null);

	function startDelete(token: ApiToken) {
		deleting = token;
		deleteProblem = null;
		deleteOpen = true;
	}

	async function confirmDelete() {
		if (!deleting) return;
		deleteBusy = true;
		deleteProblem = null;
		try {
			await deleteApiToken(api, deleting.id);
			notice = m.api_tokens_notice_deleted({ name: deleting.name });
			deleteOpen = false;
			void queryClient.invalidateQueries({ queryKey: apiTokenKeys.all });
		} catch (error) {
			deleteProblem = errorMessage(error);
		} finally {
			deleteBusy = false;
		}
	}

	function created(token: ApiToken) {
		notice = m.api_tokens_notice_created({ name: token.name });
		void queryClient.invalidateQueries({ queryKey: apiTokenKeys.all });
	}
</script>

<PageHeader title={m.nav_api_tokens()}>
	{#snippet actions()}
		<Button variant="primary" icon={Plus} onclick={() => (createOpen = true)}>
			{m.api_tokens_create_action()}
		</Button>
	{/snippet}
</PageHeader>

{#if notice}<Callout title={notice} live />{/if}
{#if emergencyToken}
	<Callout tone="warn" title={m.api_tokens_emergency_title()}>
		{m.api_tokens_emergency_body()}
	</Callout>
{/if}

{#if tokens.error}
	<Callout tone="fail" title={m.api_tokens_error_title()} live>{tokens.error.message}</Callout>
{:else if !tokens.data}
	<Card><Loading label={m.api_tokens_loading()} /></Card>
{:else if !sorted.length}
	<Card>
		<EmptyState icon={KeyRound} title={m.api_tokens_empty_title()}>
			{m.api_tokens_empty_body()}
		</EmptyState>
	</Card>
{:else}
	<Card flush>
		<ListToolbar
			searchLabel={m.api_tokens_search()}
			searchPlaceholder={m.api_tokens_search()}
			bind:search
			filterLabel={m.users_filter_label()}
			{filters}
			bind:filter
		>
			{#snippet end()}
				<span>{m.list_count({ shown: visible.length, total: sorted.length })}</span>
				<HelpTip label={m.nav_api_tokens()} help={m.api_tokens_footnote()} />
			{/snippet}
		</ListToolbar>
		<Table label={m.api_tokens_table_label()}>
			<thead>
				<tr>
					<th scope="col">{m.api_tokens_name()}</th>
					<th scope="col">{m.api_tokens_role()}</th>
					<th scope="col">{m.api_tokens_created()}</th>
					<th scope="col"><span class="visually-hidden">{m.api_tokens_column_actions()}</span></th>
				</tr>
			</thead>
			<tbody>
				{#each visible as token (token.id)}
					<tr>
						<td><span class="name">{token.name}</span></td>
						<td>{roleLabel(token.role)}</td>
						<td>
							{token.createdBy
								? m.api_tokens_created_by({
										time: formatTimestamp(token.createdAt),
										username: token.createdBy
									})
								: formatTimestamp(token.createdAt)}
						</td>
						<td class="actions">
							<IconButton
								size="sm"
								icon={Trash2}
								label={m.api_tokens_delete_label({ name: token.name })}
								onclick={() => startDelete(token)}
							/>
						</td>
					</tr>
				{/each}
			</tbody>
		</Table>
	</Card>
{/if}

<CreateTokenDialog bind:open={createOpen} onCreated={created} />

{#if deleting}
	<ConfirmDialog
		bind:open={deleteOpen}
		title={m.api_tokens_delete_title({ name: deleting.name })}
		confirmLabel={m.api_tokens_delete_confirm()}
		busy={deleteBusy}
		problem={deleteProblem}
		onConfirm={confirmDelete}
	>
		<p>{m.api_tokens_delete_body()}</p>
	</ConfirmDialog>
{/if}

<style>
	.name {
		font-weight: var(--weight-semibold);
	}

	.actions {
		text-align: right;
	}
</style>
