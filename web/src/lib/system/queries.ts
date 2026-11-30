import { queryOptions } from '@tanstack/svelte-query';
import { unwrap, type ApiClient } from '#lib/api/client.js';
import type { ResponseBody } from '#lib/api/types.js';
import { POLL_INTERVAL_MS } from '#lib/query/client.js';

export type Capabilities = ResponseBody<'/capabilities', 'get'>;
export type NomadConnection = ResponseBody<'/integrations/nomad', 'get'>;
export type VideoIPathStatus = ResponseBody<'/integrations/videoipath', 'get'>;

export function videoIPathStatusQuery(api: ApiClient, checkEndpoint = false) {
	return queryOptions({
		queryKey: ['system', 'videoipath-status', checkEndpoint] as const,
		queryFn: async () => {
			if (checkEndpoint) await unwrap(api.POST('/site/videoipath/check'));
			return unwrap(api.GET('/integrations/videoipath'));
		},
		refetchInterval: POLL_INTERVAL_MS
	});
}

export const systemKeys = {
	all: ['system'] as const,
	capabilities: () => [...systemKeys.all, 'capabilities'] as const,
	nomad: () => [...systemKeys.all, 'nomad'] as const,
	images: () => [...systemKeys.all, 'images'] as const
};

export function capabilitiesQuery(api: ApiClient) {
	return queryOptions({
		queryKey: systemKeys.capabilities(),
		queryFn: () => unwrap(api.GET('/capabilities')),
		refetchInterval: POLL_INTERVAL_MS
	});
}

export function nomadConnectionQuery(api: ApiClient) {
	return queryOptions({
		queryKey: systemKeys.nomad(),
		queryFn: () => unwrap(api.GET('/integrations/nomad')),
		refetchInterval: POLL_INTERVAL_MS
	});
}

export type ImageDistribution = ResponseBody<'/integrations/images', 'get'>;

/** The image service Hub runs on the Nomad clients, which drivers pull their images from. */
export function imageDistributionQuery(api: ApiClient) {
	return queryOptions({
		queryKey: systemKeys.images(),
		queryFn: () => unwrap(api.GET('/integrations/images')),
		refetchInterval: POLL_INTERVAL_MS
	});
}

export type NomadClients = ResponseBody<'/integrations/nomad/clients', 'get'>;
export type NomadClient = NomadClients['clients'][number];

/** The cluster's clients, with the Hub drivers and image service on each. */
export function nomadClientsQuery(api: ApiClient) {
	return queryOptions({
		queryKey: [...systemKeys.nomad(), 'clients'],
		queryFn: () => unwrap(api.GET('/integrations/nomad/clients')),
		refetchInterval: POLL_INTERVAL_MS
	});
}
