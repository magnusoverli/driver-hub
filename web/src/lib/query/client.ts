import { QueryClient } from '@tanstack/svelte-query';
import { ApiError } from '#lib/api/errors.js';

/**
 * How often live status is polled. Polling pauses while the tab is hidden (TanStack's default).
 */
export const POLL_INTERVAL_MS = 10_000;

/** How often site checks such as Nomad and VideoIPath are polled. Each is cheap to answer. */
export const STATUS_POLL_MS = 5_000;

/** Retries only what may succeed unchanged: network failures, rate limits and upstream errors. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
	if (failureCount >= 2) return false;
	return !(error instanceof ApiError) || error.transient;
}

/**
 * Options for polled status. A failure is itself an observation: it is shown after one quick
 * retry, instead of the last good state staying on screen through several retries. The next
 * poll tries again anyway.
 */
export function polledStatus(interval = STATUS_POLL_MS) {
	return {
		refetchInterval: interval,
		retry: (failureCount: number, error: Error) =>
			failureCount < 1 && shouldRetry(failureCount, error),
		retryDelay: 1000
	};
}

export function createQueryClient(): QueryClient {
	return new QueryClient({
		defaultOptions: {
			queries: {
				staleTime: 5_000,
				retry: shouldRetry,
				refetchOnWindowFocus: true
			},
			mutations: { retry: false }
		}
	});
}
