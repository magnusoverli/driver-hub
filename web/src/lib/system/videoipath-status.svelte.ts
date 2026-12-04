import type { VideoIPathStatus } from './queries';
import { OBSERVATION_TTL_MS } from '#lib/deployments/status-path.js';

/** Expire route and reader independently, including while a tab's polls are paused. */
export function currentIntegration(
	read: () => (VideoIPathStatus & { clockOffset: number }) | undefined
) {
	let tick = $state(0);
	const deadline = (at: string, offset: number) => Date.parse(at) - offset + OBSERVATION_TTL_MS;
	const status = $derived.by(() => {
		const raw = read();
		if (!raw) return undefined;
		const now = Math.max(tick, performance.now());
		const expired = (at?: string) => at && !(now < deadline(at, raw.clockOffset));
		return {
			...raw,
			...(expired(raw.observedAt) && {
				state: 'unverified' as const,
				observedAt: undefined,
				httpStatus: null
			}),
			...(expired(raw.reader?.observedAt) && { reader: { state: 'unknown' as const } })
		};
	});
	$effect(() => {
		if (!status) return;
		const times = [status.observedAt, status.reader?.observedAt].filter((at): at is string => !!at);
		if (!times.length) return;
		const next = Math.min(...times.map((at) => deadline(at, status.clockOffset)));
		const timer = setTimeout(() => (tick = next), Math.max(0, Math.ceil(next - performance.now())));
		return () => clearTimeout(timer);
	});
	return () => status;
}
