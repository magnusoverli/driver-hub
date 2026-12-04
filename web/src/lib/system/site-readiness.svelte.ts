import { createQuery } from '@tanstack/svelte-query';
import { getApi } from '#lib/api/context.js';
import { currentIntegration } from './videoipath-status.svelte';
import {
	capabilitiesQuery,
	imageDistributionQuery,
	nomadClientsQuery,
	nomadConnectionQuery,
	videoIPathStatusQuery
} from './queries';
import { siteReadiness, type ReadinessItem } from './readiness';

/**
 * The site's readiness from the same queries everywhere, so the top bar and the dashboard
 * always name the same issues. The queries are shared by key, so each is fetched once.
 */
export function useSiteReadiness(): { readonly items: ReadinessItem[] } {
	const api = getApi();
	const capabilities = createQuery(() => capabilitiesQuery(api));
	const nomad = createQuery(() => nomadConnectionQuery(api));
	const images = createQuery(() => imageDistributionQuery(api));
	const clients = createQuery(() => ({
		...nomadClientsQuery(api),
		enabled: capabilities.data?.nomadConfigured === true
	}));
	const vip = createQuery(() => ({
		...videoIPathStatusQuery(api),
		enabled: capabilities.data?.videoIPathConfigured === true
	}));
	const integration = currentIntegration(() => vip.data);
	const items = $derived(
		siteReadiness({
			capabilities: capabilities.data,
			nomad: nomad.data,
			nomadError: nomad.error,
			images: images.data,
			imagesError: images.error,
			clients: clients.data,
			clientsError: clients.error,
			videoipath: integration(),
			videoipathError: vip.error
		})
	);
	return {
		get items() {
			return items;
		}
	};
}
