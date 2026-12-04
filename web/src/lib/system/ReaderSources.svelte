<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { formatTimestamp } from '#lib/time/format.js';
	import type { Deployment } from '#lib/deployments/queries.js';
	import { readerReason } from './reader';

	let { sources }: { sources: NonNullable<Deployment['approvalEvidence']['sources']> } = $props();
	const labels = {
		reachability: m.integration_inspect_reachability,
		sync: m.reader_source_sync,
		deviceStatus: m.vip_device_status,
		placement: m.reader_source_placement
	};
</script>

<ul aria-label={m.reader_source_reads()}>
	{#each Object.entries(sources) as [key, source] (key)}
		<li>
			{labels[key as keyof typeof labels]()}:
			{#if source.reason}{readerReason(source.reason)} ·
			{/if}
			{source.lastReadAt
				? m.reader_last_read({ time: formatTimestamp(source.lastReadAt) })
				: m.reader_never_read()}
		</li>
	{/each}
</ul>
