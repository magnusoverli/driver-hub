import { ApiError } from '#lib/api/errors.js';
import { m } from '#lib/paraglide/messages.js';
import { imageDistributionSummary } from './image-distribution';
import { readerReason } from './reader';
import type {
	Capabilities,
	ImageDistribution,
	NomadConnection,
	NomadClients,
	VideoIPathStatus
} from './queries';

export type ReadinessState =
	/** Configured and, where Hub can check it, working. */
	| 'ready'
	/** Deployments cannot work until someone acts. */
	| 'attention'
	/** Optional and switched off. */
	| 'optional'
	| 'unverified'
	| 'progress'
	/** Not known yet. */
	| 'checking';

export interface ReadinessItem {
	id: 'nomad' | 'videoipath' | 'images';
	label: string;
	state: ReadinessState;
	detail: string;
	observedAt?: string;
	/** Where an administrator changes it in Hub. */
	settingsRoute?: '/(app)/environment/nomad' | '/(app)/environment/videoipath';
}

export interface ReadinessInput {
	capabilities: Capabilities | undefined;
	nomad: NomadConnection | undefined;
	nomadError: unknown;
	images: ImageDistribution | undefined;
	imagesError: unknown;
	clients?: NomadClients;
	clientsError?: unknown;
	videoipath?: VideoIPathStatus;
	videoipathError?: unknown;
	/** When Hub last answered about Nomad and image distribution, in epoch milliseconds. */
	updatedAt?: { nomad?: number; images?: number };
}

function imagesItem({ images, imagesError }: ReadinessInput): ReadinessItem {
	const base = {
		id: 'images',
		label: m.readiness_images(),
		settingsRoute: '/(app)/environment/nomad'
	} as const;
	if (imagesError) {
		const detail = imagesError instanceof ApiError ? imagesError.message : m.error_unexpected();
		return { ...base, state: 'attention', detail: m.readiness_images_unknown({ detail }) };
	}
	if (!images) return { ...base, state: 'checking', detail: m.readiness_checking() };
	return {
		...base,
		state:
			images.state === 'ready'
				? 'ready'
				: ['copying', 'starting'].includes(images.state)
					? 'progress'
					: 'attention',
		detail: imageDistributionSummary(images)
	};
}

function nomadItem({ nomad, nomadError, clients, clientsError }: ReadinessInput): ReadinessItem {
	const base = {
		id: 'nomad',
		label: m.readiness_nomad(),
		settingsRoute: '/(app)/environment/nomad'
	} as const;
	if (nomadError) {
		const detail = nomadError instanceof ApiError ? nomadError.message : m.error_unexpected();
		return { ...base, state: 'attention', detail: m.readiness_nomad_unreachable({ detail }) };
	}
	switch (nomad?.state) {
		case 'connected': {
			const connected = m.readiness_nomad_connected({ namespace: nomad.namespace });
			if (clientsError || clients?.reason) {
				const reason =
					!clientsError && clients?.reason === 'access_denied'
						? m.nomad_clients_no_access()
						: m.readiness_clients_unknown();
				return { ...base, state: 'unverified', detail: `${connected} · ${reason}` };
			}
			if (!clients) return { ...base, state: 'unverified', detail: connected };
			const target = clients.clients.filter((client) => client.inDatacenters);
			const usable = target.filter(
				(client) => client.status === 'ready' && client.eligible && !client.draining
			);
			return {
				...base,
				state: usable.length ? 'ready' : 'attention',
				detail: `${connected} · ${m.nomad_clients_ready({ ready: usable.length, total: target.length })}`
			};
		}
		case 'no_leader':
			return { ...base, state: 'attention', detail: m.readiness_nomad_no_leader() };
		case 'not_configured':
			return { ...base, state: 'attention', detail: m.readiness_nomad_not_configured() };
		default:
			return { ...base, state: 'checking', detail: m.readiness_checking() };
	}
}

/**
 * What the site needs before drivers can be deployed, in the order an administrator sets it up.
 * Only reports what the manager states; a configured target is not claimed to be reachable.
 * Without a site VideoIPath target, each device enters its own connection, so it is optional.
 * Optional features such as source builds are not readiness; they are listed under Advanced.
 */
export function siteReadiness(input: ReadinessInput): ReadinessItem[] {
	const { capabilities, videoipath, videoipathError } = input;
	const checking = { state: 'checking' as const, detail: m.readiness_checking() };
	let target: Pick<ReadinessItem, 'state' | 'detail' | 'observedAt'> = checking;
	if (capabilities && !capabilities.videoIPathConfigured) {
		target = { state: 'optional', detail: m.readiness_videoipath_missing() };
	} else if (capabilities) {
		target = { state: 'unverified', detail: m.readiness_videoipath_configured() };
		if (videoipath && !videoipathError && videoipath.state !== 'not_configured') {
			const answered = ['auth_required', 'upgrade_required'].includes(videoipath.state);
			const unverified = videoipath.state === 'unverified';
			const reader = videoipath.reader;
			target = {
				state:
					reader?.state === 'failing'
						? 'attention'
						: unverified
							? 'unverified'
							: answered
								? 'ready'
								: 'attention',
				observedAt: videoipath.observedAt,
				detail: [
					unverified
						? m.readiness_videoipath_configured()
						: answered
							? m.readiness_endpoint_answered()
							: m.readiness_endpoint_problem({
									state: [videoipath.state.replaceAll('_', ' '), videoipath.httpStatus]
										.filter(Boolean)
										.join(' · ')
								}),
					reader?.state === 'failing'
						? m.readiness_reader_problem({ reason: readerReason(reader.reason ?? 'unknown') })
						: reader?.state === 'reading'
							? m.readiness_reader_reading()
							: videoipath.readerConfigured
								? m.readiness_reader_configured()
								: m.readiness_reader_missing()
				].join(' ')
			};
		}
	}
	const at = (item: ReadinessItem, time?: number) =>
		time ? { ...item, observedAt: new Date(time).toISOString() } : item;
	return [
		at(nomadItem(input), input.updatedAt?.nomad),
		{
			id: 'videoipath',
			label: m.readiness_videoipath(),
			settingsRoute: '/(app)/environment/videoipath',
			...target
		},
		at(imagesItem(input), input.updatedAt?.images)
	];
}
