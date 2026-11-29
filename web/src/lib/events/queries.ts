import { queryOptions } from '@tanstack/svelte-query';
import { unwrap, type ApiClient } from '#lib/api/client.js';
import type { Schema } from '#lib/api/types.js';

export type DeploymentEvent = Schema<'DeploymentEvent'>;

export const eventKeys = {
	all: ['events'] as const,
	list: (nodeId?: string) => [...eventKeys.all, nodeId ?? 'all'] as const
};

/** Lifecycle changes, newest first; for one device when `nodeId` is given. */
export function eventsQuery(api: ApiClient, nodeId?: string) {
	return queryOptions({
		queryKey: eventKeys.list(nodeId),
		queryFn: async () =>
			(await unwrap(api.GET('/events', { params: { query: nodeId ? { nodeId } : {} } }))).events,
		refetchInterval: 30_000
	});
}
