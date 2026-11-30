<script lang="ts">
	import { getApi } from '#lib/api/context.js';
	import { unwrap } from '#lib/api/client.js';
	import { errorMessage } from '#lib/api/messages.js';
	import { m } from '#lib/paraglide/messages.js';
	import Button from '#lib/ui/Button.svelte';
	import { toast } from 'svelte-sonner';

	let {
		nodeId,
		deviceRevision,
		secretKey
	}: { nodeId: string; deviceRevision: number; secretKey: string } = $props();
	const api = getApi();
	let value = $state('');
	let busy = $state(false);
	let message = $state('');

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (!value || busy) return;
		busy = true;
		message = '';
		try {
			await unwrap(
				api.PUT('/deployments/{nodeId}/secret', {
					params: { path: { nodeId } },
					body: { deviceRevision, key: secretKey, value }
				})
			);
			toast.success(m.device_secret_saved());
		} catch (error) {
			message = errorMessage(error);
		} finally {
			value = '';
			busy = false;
		}
	}
</script>

<form onsubmit={save}>
	<label>
		{m.device_secret_value({ key: secretKey })}
		<input type="password" autocomplete="new-password" bind:value disabled={busy} />
	</label>
	<Button type="submit" size="sm" disabled={!value || busy}>{m.device_save_secret()}</Button>
	{#if message}<span role="alert">{message}</span>{/if}
</form>
