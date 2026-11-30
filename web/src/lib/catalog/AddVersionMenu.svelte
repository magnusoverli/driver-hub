<script lang="ts">
	import { DropdownMenu } from 'bits-ui';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import GitBranch from '@lucide/svelte/icons/git-branch';
	import Plus from '@lucide/svelte/icons/plus';
	import Upload from '@lucide/svelte/icons/upload';
	import { useQueryClient } from '@tanstack/svelte-query';
	import { m } from '#lib/paraglide/messages.js';
	import { toast } from 'svelte-sonner';
	import Button from '#lib/ui/Button.svelte';
	import type { Acquisitions } from './acquisitions.svelte.js';
	import BuildDialog from './BuildDialog.svelte';
	import ImportDialog from './ImportDialog.svelte';
	import { catalogKeys, type BuildInput, type Identity } from './queries';

	let {
		driverId,
		acquisitions,
		buildsEnabled,
		building,
		onImported
	}: {
		driverId?: string;
		acquisitions: Acquisitions;
		buildsEnabled: boolean;
		building: boolean;
		onImported?: () => void;
	} = $props();

	const client = useQueryClient();
	let importOpen = $state(false);
	let buildOpen = $state(false);

	function imported(release: Identity) {
		onImported?.();
		toast.success(m.catalog_import_done({ driver: release.driverId, version: release.version }));
		void client.invalidateQueries({ queryKey: catalogKeys.retained() });
	}
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant={driverId ? 'secondary' : 'primary'} icon={Plus}>
				{driverId ? m.catalog_add_version() : m.catalog_add_custom()}
				<ChevronDown size={15} aria-hidden="true" />
			</Button>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Portal>
		<DropdownMenu.Content class="menu-content" align="end" sideOffset={6}>
			<DropdownMenu.Item
				class="menu-item"
				onSelect={() => {
					acquisitions.clear();
					importOpen = true;
				}}
			>
				<Upload size={15} aria-hidden="true" />
				{m.catalog_import()}
			</DropdownMenu.Item>
			<DropdownMenu.Item
				class="menu-item"
				disabled={!buildsEnabled}
				onSelect={() => (buildOpen = true)}
			>
				<GitBranch size={15} aria-hidden="true" />
				<span class="menu-text">
					{m.catalog_build_menu()}
					{#if !buildsEnabled}<small>{m.catalog_build_off_short()}</small>{/if}
				</span>
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Portal>
</DropdownMenu.Root>

{#if importOpen}
	<ImportDialog bind:open={importOpen} fixedDriverId={driverId} onImported={imported} />
{/if}
{#if buildOpen}
	<BuildDialog
		bind:open={buildOpen}
		fixedDriverId={driverId}
		busy={acquisitions.submitting || building}
		submit={(input: BuildInput) => acquisitions.start(input)}
	/>
{/if}

<style>
	.menu-text {
		display: flex;
		flex-direction: column;
	}

	.menu-text small {
		font-size: var(--text-xs);
	}
</style>
