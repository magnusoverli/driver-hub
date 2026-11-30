import { freshStatus, OBSERVATION_TTL_MS, type Observations } from './status-path';

/** Recheck cached evidence only when the data changes or the next observation expires. */
export function freshObservations<T extends Observations>(read: () => T[]) {
	let expiry = $state(0);
	const rows = $derived.by(() => {
		const now = Math.max(Date.now(), expiry);
		return read().map((row) => freshStatus(row, now));
	});
	$effect(() => {
		let next = Infinity;
		for (const row of rows) {
			if (row.deviceConnection?.observedAt) {
				next = Math.min(next, Date.parse(row.deviceConnection.observedAt) + OBSERVATION_TTL_MS);
			}
			if (
				row.runtimeObservedAt &&
				row.runtimeState !== 'unknown' &&
				row.runtimeState !== 'other_target'
			)
				next = Math.min(next, Date.parse(row.runtimeObservedAt) + OBSERVATION_TTL_MS);
			if (row.approval !== 'unknown' && row.approvalEvidence?.observedAt) {
				next = Math.min(next, Date.parse(row.approvalEvidence.observedAt) + OBSERVATION_TTL_MS);
			}
			if (row.communication !== 'unknown' && row.communicationEvidence.observedAt) {
				next = Math.min(
					next,
					Date.parse(row.communicationEvidence.observedAt) + OBSERVATION_TTL_MS
				);
			}
		}
		if (!Number.isFinite(next)) return;
		const timer = setTimeout(() => (expiry = next), Math.max(0, next - Date.now()));
		return () => clearTimeout(timer);
	});
	return () => rows;
}
