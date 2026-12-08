import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RequestError } from './errors.js';

// A host-written marker authorizes one direction of one move. Using the original
// cluster origin in the key keeps approvals separate across clusters and repeated moves.
function marker(directory, original, target) {
  const key = createHash('sha256').update(JSON.stringify([original, target])).digest('hex');
  return join(directory, 'nomad-origin-trust', key);
}

export function approvedNomadMove(directory, original, target) {
  try {
    return lstatSync(marker(directory, original, target), { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    throw new RequestError(422, 'Hub cannot read its local Nomad address approvals.', 'nomad_approval_unreadable');
  }
}

function canonicalOrigin(value) {
  const url = URL.canParse(value) && new URL(value);
  if (!/^https?:\/\/[^/?#@\\\s*]+\/?$/i.test(value) || !url ||
    !/^[a-z0-9._:[\]-]+$/i.test(url.hostname) || url.pathname !== '/') {
    throw new Error('Supply each Nomad API origin as an HTTP or HTTPS URL with no credentials, wildcard or path.');
  }
  return url.origin;
}

// Called only by the host-side CLI, never by a management API route.
export async function setNomadMoveApproval(directory, action, from, to) {
  const original = canonicalOrigin(from), target = canonicalOrigin(to);
  if (original === target) throw new Error('These addresses already have the same origin.');
  const file = marker(directory, original, target);
  if (action === 'revoke') {
    await rm(file, { force: true });
  } else if (action === 'approve') {
    await mkdir(join(directory, 'nomad-origin-trust'), { recursive: true, mode: 0o700 });
    try {
      await writeFile(file, `${original}\n${target}\n`, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST' || !approvedNomadMove(directory, original, target)) throw error;
    }
  } else {
    throw new Error('Expected approve or revoke.');
  }
  return { original, target };
}
