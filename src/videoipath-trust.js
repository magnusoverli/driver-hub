import { createHash, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readEnvironment } from './environment.js';
import { expect } from './errors.js';

// Only a CA explicitly assigned to this endpoint may leave the manager. In particular
// NODE_EXTRA_CA_CERTS can contain roots for Nomad, GitHub, and unrelated sites.
export async function withSiteTrust(profile, env = process.env) {
  if (!profile) return profile;
  const target = env.DRIVER_HUB_VIDEOIPATH_CA_ENDPOINT;
  let file = env.DRIVER_HUB_VIDEOIPATH_CA_FILE;
  const explicit = Boolean(target || file);
  let url;
  try { url = new URL(explicit ? target : profile.url); } catch { /* Validate below. */ }
  const secureEndpoint = url?.protocol === 'wss:' && url.pathname === '/x-driver/v1' &&
    !url.search && !url.hash && !url.username && !url.password;
  if (explicit) {
    expect(file && secureEndpoint,
      'Set both DRIVER_HUB_VIDEOIPATH_CA_ENDPOINT (full WSS driver URL) and DRIVER_HUB_VIDEOIPATH_CA_FILE', 422,
      'invalid_site_trust');
    if (url.href !== profile.url) return profile;
  } else {
    if (!secureEndpoint) return profile;
    const key = createHash('sha256').update(url.href).digest('hex');
    file = join(readEnvironment(env).siteDir, 'videoipath-trust', `${key}.pem`);
  }
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) {
    if (!explicit && error.code === 'ENOENT') return profile;
    expect(false, 'The manager cannot read the CA file designated for this VideoIPath site', 422, 'invalid_site_trust');
  }
  return { ...profile, caBundle: publicCaBundle(text) };
}

// Parse the entire file; accepting the first X509 block alone could distribute an appended
// private key. Re-encode the parsed certificates so only certificate bytes enter Nomad.
export function publicCaBundle(text) {
  const invalid = () => expect(false, 'Use a PEM bundle containing only public CA certificates', 422, 'invalid_site_trust');
  if (typeof text !== 'string' || text.length > 128 * 1024) invalid();
  const blocks = [...text.matchAll(/-----BEGIN CERTIFICATE-----\s+([A-Za-z0-9+/=\s]+?)-----END CERTIFICATE-----/g)];
  if (!blocks.length || text.replace(/\s/g, '') !== blocks.map(([block]) => block).join('').replace(/\s/g, '')) invalid();
  return blocks.map(([block, body]) => {
    let cert;
    try { cert = new X509Certificate(block); } catch { invalid(); }
    if (!cert.ca || cert.raw.toString('base64') !== body.replace(/\s/g, '')) invalid();
    return cert.toString().trimEnd() + '\n';
  }).join('');
}
