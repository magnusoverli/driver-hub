import { m } from '#lib/paraglide/messages.js';
import { isSemanticVersion } from './validation';

export type ReleaseVersion = { version: string; softwareVersion?: string };
const buildPrefix = '0.0.0-local.';
export const isBuild = (version: string) => version.startsWith(buildPrefix);

/** Local UUIDs identify images; only a declared SemVer can establish their order. */
export function precedenceVersion({ version, softwareVersion }: ReleaseVersion) {
	if (!isBuild(version)) return version;
	return softwareVersion && isSemanticVersion(softwareVersion) ? softwareVersion : undefined;
}

export function releaseVersionLabel(
	{ version, softwareVersion }: ReleaseVersion,
	peers: readonly { version: string }[] = []
) {
	if (!softwareVersion || !isBuild(version)) return version;
	let end = buildPrefix.length + 8;
	while (
		end < version.length &&
		peers.some(
			(other) => other.version !== version && other.version.startsWith(version.slice(0, end))
		)
	)
		end++;
	return m.catalog_build_version({
		version: softwareVersion,
		build: version.slice(buildPrefix.length, end)
	});
}

type DriverRelease = ReleaseVersion & { driverId: string };

/** Resolve a stored identity for display without changing its selection or deployment value. */
export function retainedVersionLabel(release: DriverRelease, retained: readonly DriverRelease[]) {
	if (!isBuild(release.version)) return release.version;
	const peers = retained.filter((other) => other.driverId === release.driverId);
	const match = peers.find((other) => other.version === release.version);
	return releaseVersionLabel(release.softwareVersion ? release : (match ?? release), peers);
}
