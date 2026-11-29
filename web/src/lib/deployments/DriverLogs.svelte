<script lang="ts">
	import { getApi } from '#lib/api/context.js';
	import { unwrap } from '#lib/api/client.js';
	import { errorMessage } from '#lib/api/messages.js';
	import { m } from '#lib/paraglide/messages.js';
	import Button from '#lib/ui/Button.svelte';

	let { nodeId, allocationId }: { nodeId: string; allocationId: string } = $props();
	const api = getApi();
	let text = $state('');
	let busy = $state(false);

	async function load(stream: 'stdout' | 'stderr') {
		busy = true;
		try {
			const result = await unwrap(
				api.GET('/deployments/{nodeId}/logs', {
					params: { path: { nodeId }, query: { allocationId, stream } }
				})
			);
			text = result.text || m.device_logs_empty();
		} catch (error) {
			text = errorMessage(error);
		} finally {
			busy = false;
		}
	}
</script>

{#each ['stdout', 'stderr'] as stream (stream)}
	<Button size="sm" disabled={busy} onclick={() => load(stream === 'stdout' ? 'stdout' : 'stderr')}>
		{m.device_logs({ stream })}
	</Button>
{/each}
{#if text}<pre>{text}</pre>{/if}

<style>
	pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		max-height: 20rem;
		overflow: auto;
	}
</style>
