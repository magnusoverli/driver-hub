<script lang="ts">
	import StateIndicator from '#lib/ui/StateIndicator.svelte';
	import type { CommunicationEvidence } from './queries';
	import { checkTone, runTone } from './states';
	import type { StatusInput } from './status-path';
	import { checkState, checkStateLabel, condition, runState, runStateLabel } from './view';

	type Props = { input: StatusInput & { communicationEvidence: CommunicationEvidence } };

	let { input }: Props = $props();
	const run = $derived(runState(input));
	// A failing control check is worth a second word: the driver runs, but does not control the device.
	const failing = $derived(condition(input) === 'check-failed');
	const check = $derived(checkState(input));
</script>

<span class="condition" data-condition={condition(input)}>
	<StateIndicator tone={runTone[run]} label={runStateLabel(run)} />
	{#if failing}
		<StateIndicator tone={checkTone[check]} label={checkStateLabel(check)} />
	{/if}
</span>

<style>
	.condition {
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
		white-space: nowrap;
	}
</style>
