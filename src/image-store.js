import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const digestPattern = /^sha256:[0-9a-f]{64}$/;

// Both the manager and the Nomad registry serve verified indexes from the same disk format.
export class ImageStore {
  constructor(root) { this.root = root; }

  async info(key) {
    if (!/^[0-9a-f]{64}$/.test(key)) return null;
    try {
      return JSON.parse(await readFile(join(this.root, key, 'verified.json'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
}
