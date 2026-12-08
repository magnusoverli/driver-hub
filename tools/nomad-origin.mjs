import { readEnvironment } from '../src/environment.js';
import { setNomadMoveApproval } from '../src/nomad-origin-trust.js';

const [action, from, to, ...extra] = process.argv.slice(2);
try {
  if (!['approve', 'revoke'].includes(action) || !from || !to || extra.length) {
    throw new Error('Usage: node tools/nomad-origin.mjs <approve|revoke> <original-api-origin> <new-api-origin>');
  }
  const { original, target } = await setNomadMoveApproval(readEnvironment().siteDir, action, from, to);
  console.log(`Local Nomad move approval ${action === 'approve' ? 'saved' : 'removed'}: ${original} -> ${target}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
