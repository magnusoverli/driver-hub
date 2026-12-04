import { freshStatus, OBSERVATION_TTL_MS, type TimedObservations } from './status-path';

/** Recheck cached evidence only when the data changes or the next observation expires. */
export function freshObservations<T extends TimedObservations>(read: () => T[]) {
	let expiry = $state(0);
	const rows = $derived.by(() => {
		const now = Math.max(performance.now(), expiry);
		return read().map((row) => freshStatus(row, row.observationClockOffset + now));
	});
	$effect(() => {
		let next = Infinity;
		for (const row of rows) {
			const schedule = (at?: string) => {
				if (at) {
					const deadline = Date.parse(at) - row.observationClockOffset + OBSERVATION_TTL_MS;
					if (Number.isFinite(deadline)) next = Math.min(next, deadline);
				}
			};
			if (row.deviceConnection?.observedAt) {
				schedule(row.deviceConnection.observedAt);
			}
			if (row.runtimeState && row.runtimeState !== 'unknown' && row.runtimeState !== 'other_target')
				schedule(row.runtimeObservedAt);
			if (row.approval !== 'unknown') schedule(row.approvalEvidence?.observedAt);
			schedule(row.communicationEvidence.observedAt);
			for (const report of row.standbyReports ?? []) schedule(report.observedAt);
		}
		if (!Number.isFinite(next)) return;
		const timer = setTimeout(
			() => (expiry = next),
			Math.max(0, Math.ceil(next - performance.now()))
		);
		return () => clearTimeout(timer);
	});
	return () => rows;
}
