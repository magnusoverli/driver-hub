import { queryOptions } from '@tanstack/svelte-query';
import { unwrap, type ApiClient } from '#lib/api/client.js';
import type { RequestBody, Schema } from '#lib/api/types.js';
import { m } from '#lib/paraglide/messages.js';

export type Site = Schema<'Site'>;
export type NomadInput = RequestBody<'/site/nomad', 'put'>;
export type VideoIPathInput = RequestBody<'/site/videoipath', 'put'>;
export type DeploymentInput = RequestBody<'/site/deployment', 'put'>;
export type ManagerInput = RequestBody<'/site/manager', 'put'>;
export type EnvironmentSetting = Schema<'EnvironmentSetting'>;
/** The parts of the site settings that are saved separately. */
export type SitePart = 'nomad' | 'videoipath' | 'deployment' | 'manager';

export const siteKeys = {
	all: ['site'] as const,
	settings: () => [...siteKeys.all, 'settings'] as const,
	environment: () => [...siteKeys.all, 'environment'] as const
};

export function siteQuery(api: ApiClient) {
	return queryOptions({
		queryKey: siteKeys.settings(),
		queryFn: () => unwrap(api.GET('/site'))
	});
}

/** Startup settings from the manager's environment. They change only when it restarts. */
export function environmentQuery(api: ApiClient) {
	return queryOptions({
		queryKey: siteKeys.environment(),
		queryFn: async () => (await unwrap(api.GET('/site/environment'))).settings,
		staleTime: Infinity
	});
}

export function configureNomad(api: ApiClient, input: NomadInput): Promise<Site> {
	return unwrap(api.PUT('/site/nomad', { body: input }));
}

export function configureDeployment(api: ApiClient, input: DeploymentInput): Promise<Site> {
	return unwrap(api.PUT('/site/deployment', { body: input }));
}

export function configureManager(api: ApiClient, input: ManagerInput): Promise<Site> {
	return unwrap(api.PUT('/site/manager', { body: input }));
}

/**
 * The revision to save a form with. One revision covers all site settings, so saving one form
 * moves it on for the others. A form filled from `basis` may use the current revision as long as
 * its own part is unchanged; otherwise it keeps the old one and the manager reports the conflict.
 */
export function revisionFor(basis: Site, current: Site, part: SitePart): number {
	return JSON.stringify(basis[part]) === JSON.stringify(current[part])
		? current.revision
		: basis.revision;
}

export function configureVideoIPath(api: ApiClient, input: VideoIPathInput): Promise<Site> {
	return unwrap(api.PUT('/site/videoipath', { body: input }));
}

/** Removes a per-device token from the pool by fingerprint. Revocation stays in VideoIPath. */
export function removeToken(api: ApiClient, fingerprint: string, revision: number): Promise<Site> {
	return unwrap(
		api.DELETE('/site/videoipath/tokens/{fingerprint}', {
			params: { path: { fingerprint }, query: { revision } }
		})
	);
}

function parseEndpoint(value: string, scheme = 'https'): URL | null {
	const trimmed = value.trim();
	if (!trimmed || /[\s\\?#@]/.test(trimmed)) return null;
	const explicit = trimmed.includes('://');
	// A bare IPv6 address needs brackets to become a URL host.
	const host =
		!explicit && !trimmed.startsWith('[') && trimmed.split(':').length > 2
			? `[${trimmed}]`
			: trimmed;
	try {
		return new URL(explicit ? trimmed : `${scheme}://${host}`);
	} catch {
		return null;
	}
}

/**
 * The Nomad API origin the manager will use, as it normalizes it: a bare host or IP address
 * keeps the current scheme and port (HTTPS on 4646 for a new cluster).
 */
export function nomadOrigin(value: string, current?: string | null): string | null {
	const previous = current ? new URL(current) : null;
	const url = parseEndpoint(value, previous?.protocol.slice(0, -1));
	if (!url || !['http:', 'https:'].includes(url.protocol) || url.pathname !== '/') return null;
	const host = value.trim();
	const bareIPv6 = !host.startsWith('[') && host.split(':').length > 2;
	if (!host.includes('://') && (bareIPv6 || !/:\d+\/?$/.test(host)))
		url.port = previous ? previous.port : '4646';
	return url.origin;
}

/** Quote each origin as one argument, even when the address came from pasted input. */
export function nomadMoveCommand(original: string, target: string): string {
	const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
	return `docker compose exec -T manager node /app/tools/nomad-origin.mjs approve ${quote(original)} ${quote(target)}`;
}

/** The driver WebSocket endpoint the manager derives from a VideoIPath address. */
export function videoIPathEndpoint(value: string, tls = true): string | null {
	const url = parseEndpoint(value, tls ? 'wss' : 'ws');
	if (!url || !['ws:', 'http:', 'wss:', 'https:'].includes(url.protocol)) return null;
	if (url.pathname !== '/' && url.pathname !== '/x-driver/v1') return null;
	return `${['https:', 'wss:'].includes(url.protocol) ? 'wss' : 'ws'}://${url.host}/x-driver/v1`;
}

/** The HTTP(S) origin the manager saves for the Nomad web interface, or null when it would refuse. */
export function nomadUiOrigin(value: string): string | null {
	try {
		const url = new URL(value.trim());
		const bare = url.pathname === '/' && !url.search && !url.hash;
		return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && bare
			? url.origin
			: null;
	} catch {
		return null;
	}
}

export function deploymentInput(
	revision: number,
	form: { nomadUiOrigin: string; sharedWriters: boolean }
): DeploymentInput {
	const ui = form.nomadUiOrigin.trim();
	return {
		revision,
		nomadUiOrigin: ui ? nomadUiOrigin(ui) : null,
		sharedWriters: form.sharedWriters
	};
}

const NAMESPACE = /^[a-zA-Z0-9_-]+$/;
const DATACENTER = /^[\w.*-]+$/;

export function namespaceProblem(value: string): string | null {
	return NAMESPACE.test(value.trim()) ? null : m.nomad_error_namespace();
}

/** Datacenters separated by commas or spaces. */
export function parseDatacenters(value: string): string[] {
	return value
		.split(/[\s,]+/)
		.map((entry) => entry.trim())
		.filter(Boolean);
}

export function datacentersProblem(value: string): string | null {
	const datacenters = parseDatacenters(value);
	if (!datacenters.length) return m.nomad_error_datacenters_required();
	return datacenters.every((dc) => DATACENTER.test(dc)) ? null : m.nomad_error_datacenters();
}

/** Bearer tokens, one per line or separated by spaces; duplicates are entered once. */
export function parseTokens(value: string): string[] {
	return [...new Set(value.split(/\s+/).filter(Boolean))];
}

export function tokenProblem(token: string): string | null {
	if (!token) return m.videoipath_error_token_required();
	if (token.length > 8192) return m.videoipath_error_token_long();
	return null;
}

/** How the saved Nomad ACL token is treated when the connection is saved. */
export type NomadTokenChoice = 'keep' | 'replace' | 'none';

/** A plain-HTTP address on another machine: the manager sends a token there only when allowed. */
export function isRemotePlainHttp(origin: string | null): boolean {
	if (!origin?.startsWith('http://')) return false;
	return !['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
}

export function nomadInput(
	revision: number,
	form: {
		address: string;
		distributionAddress?: string;
		namespace: string;
		datacenters: string;
		tokenChoice: NomadTokenChoice;
		token: string;
		plainHttp: boolean;
		switchCluster?: boolean;
	},
	saved: Site['nomad']
): NomadInput {
	const input: NomadInput = { revision };
	if (nomadOrigin(form.address, form.switchCluster ? null : saved.address) !== saved.address) {
		input.address = form.address.trim();
		if (saved.address && !form.switchCluster) input.sameCluster = true;
	}
	if (form.namespace.trim() !== saved.namespace) input.namespace = form.namespace.trim();
	const datacenters = parseDatacenters(form.datacenters);
	if (JSON.stringify(datacenters) !== JSON.stringify(saved.datacenters))
		input.datacenters = datacenters;
	if (form.plainHttp !== saved.plainHttp) input.plainHttp = form.plainHttp;
	if (form.tokenChoice === 'replace') input.token = form.token.trim();
	if (form.distributionAddress !== undefined) {
		const distributionAddress = form.distributionAddress.trim() || null;
		if (distributionAddress !== saved.distributionAddress)
			input.distributionAddress = distributionAddress;
	}
	if (form.tokenChoice === 'none' && saved.tokenConfigured) input.token = null;
	return input;
}
