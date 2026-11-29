<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { clock } from '#lib/time/clock.svelte.js';
	import { formatAge } from '#lib/time/format.js';
	import Strip, { type StatusCell } from '#lib/ui/StatusStrip.svelte';
	import type { Deployment } from './queries';
	import { checkTone, inventoryTone, runTone } from './states';
	import { detailStatusInput } from './status-path';
	import {
		checkState,
		checkStateLabel,
		hopExplanations,
		inventoryState,
		inventoryStateLabel,
		runState,
		runStateLabel
	} from './view';

	let { deployment }: { deployment: Deployment } = $props();

	const cells = $derived.by((): StatusCell[] => {
		const input = {
			...detailStatusInput(deployment),
			communicationEvidence: deployment.communicationEvidence
		};
		const explanations = hopExplanations(input);
		const run = runState(input);
		const check = checkState(input);
		const inventory = inventoryState(input);
		const allocation = input.allocation;
		const started = run === 'running' ? allocation?.startedAt : undefined;
		const vip = deployment.approvalEvidence?.device;
		const readerMissing = deployment.approvalEvidence?.reason === 'reader_not_configured';
		return [
			{
				id: 'desired',
				label: m.status_requested(),
				tone:
					input.requested === 'running' ? 'ok' : input.requested === 'stopped' ? 'muted' : 'warn',
				state:
					input.requested === 'running'
						? m.requested_running()
						: input.requested === 'stopped'
							? m.requested_stopped()
							: m.state_unknown(),
				sub: m.status_revision({ revision: deployment.revision }),
				explanation: explanations.requested
			},
			{
				id: 'allocation',
				label: m.conditions_allocation(),
				tone: runTone[run],
				state: runStateLabel(run),
				sub: allocation?.host
					? [
							allocation.host,
							started ? m.conditions_up({ age: formatAge(started, clock.now) }) : undefined,
							allocation.restarts ? m.status_restarts({ count: allocation.restarts }) : undefined
						]
							.filter(Boolean)
							.join(' · ')
					: undefined,
				explanation: explanations.allocation
			},
			{
				id: 'control',
				label: m.conditions_control(),
				tone: checkTone[check],
				state: check === 'inactive' ? m.check_not_running() : checkStateLabel(check),
				at: deployment.communicationEvidence.observedAt,
				explanation: explanations.control
			},
			{
				id: 'inventory',
				label: m.nav_videoipath(),
				tone: readerMissing && !vip?.stateName ? 'muted' : inventoryTone[inventory],
				state:
					vip?.stateName ?? (readerMissing ? m.status_not_read() : inventoryStateLabel(inventory)),
				sub: vip?.stateName ? inventoryStateLabel(inventory) : undefined,
				at: deployment.approvalEvidence?.observedAt,
				explanation: explanations.approval
			}
		];
	});
</script>

<Strip {cells} />
