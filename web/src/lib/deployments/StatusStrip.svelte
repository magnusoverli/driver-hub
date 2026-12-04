<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { clock } from '#lib/time/clock.svelte.js';
	import { formatAge, formatTimestamp } from '#lib/time/format.js';
	import Strip, { type StatusCell } from '#lib/ui/StatusStrip.svelte';
	import type { Deployment } from './queries';
	import { checkTone, runTone } from './states';
	import { detailStatusInput } from './status-path';
	import {
		checkState,
		checkStateLabel,
		hopExplanations,
		integrationStage,
		videoIPathConnectivity,
		deviceContact,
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
		const contact = deviceContact(deployment);
		const allocation = input.allocation;
		const started = run === 'running' ? allocation?.startedAt : undefined;
		const readerMissing = deployment.approvalEvidence?.reason === 'reader_not_configured';
		const result: StatusCell[] = [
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
				id: 'device-connection',
				label: m.contact_title(),
				tone: contact.tone,
				state: contact.label,
				sub: [
					deployment.deviceConnection?.detail,
					deployment.deviceConnection?.lastExchangeAt
						? m.contact_last_exchange({
								time: formatTimestamp(deployment.deviceConnection.lastExchangeAt)
							})
						: undefined
				]
					.filter(Boolean)
					.join(' · '),
				at: deployment.deviceConnection?.observedAt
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
				label: m.integration_title(),
				// Unknown because the reader failed is a problem, not merely an absence of data.
				tone: !readerMissing && deployment.approval === 'unknown' ? 'warn' : 'neutral',
				state: readerMissing ? m.status_not_read() : integrationStage(input),
				at: deployment.approvalEvidence?.observedAt,
				explanation: explanations.approval
			}
		];
		if (!readerMissing) {
			const connectivity = videoIPathConnectivity(input);
			result.push({
				id: 'vip-connectivity',
				label: m.integration_connectivity_title(),
				tone: connectivity.tone,
				state: connectivity.label,
				at: deployment.approvalEvidence.sources?.reachability?.lastReadAt,
				explanation: m.inspect_evidence_scope()
			});
		}
		return result;
	});
</script>

<Strip {cells} />
