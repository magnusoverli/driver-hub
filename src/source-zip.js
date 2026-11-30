import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { expect, RequestError } from './errors.js';

export async function unpackSource(encoded, root) {
  expect(typeof encoded === 'string' && encoded.length <= 12 * 1024 * 1024, 'Source ZIP exceeds 9 MiB', 413);
  const bytes = Buffer.from(encoded, 'base64');
  expect(bytes.length && bytes.toString('base64') === encoded, 'Invalid ZIP encoding');
  let zip;
  let total = 0;
  const contexts = [];
  try {
    zip = await yauzl.fromBufferPromise(bytes, { lazyEntries: true });
    expect(zip.entryCount <= 4096, 'Too many source ZIP entries');
    for await (const entry of zip.eachEntry()) {
      const directory = entry.fileName.endsWith('/');
      const parts = entry.fileName.replace(/\/$/, '').split('/');
      expect(parts.every(p => p && !/[<>:"|?*\x00-\x1f]/.test(p) && !/[. ]$/.test(p) &&
        !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)), 'Invalid ZIP path');
      const kind = (entry.externalFileAttributes >>> 16) & 0o170000;
      expect(!kind || kind === (directory ? 0o040000 : 0o100000), 'Unsupported ZIP entry');
      total += entry.uncompressedSize;
      expect(total <= 64 * 1024 * 1024, 'Expanded ZIP exceeds 64 MiB');
      const path = join(root, ...parts);
      await mkdir(directory ? path : dirname(path), { recursive: true });
      if (directory) continue;
      const mode = entry.externalFileAttributes >>> 16 & 0o111 ? 0o700 : 0o600;
      await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(path, { flags: 'wx', mode }));
      if (parts.at(-1) === 'Dockerfile') contexts.push(dirname(path));
    }
    expect(contexts.length === 1, 'Include exactly one Dockerfile in the driver ZIP');
    return contexts[0];
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(422, 'Cannot unpack driver ZIP');
  } finally {
    zip?.close();
  }
}
