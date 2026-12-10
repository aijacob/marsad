import { inflateRawSync } from 'node:zlib';
import { UpstreamError } from './upstream.js';

// Reads the one file inside a single-entry zip, the way GDELT publishes its
// 15-minute updates. Sizes come from the central directory, and the
// uncompressed size is capped before anything is inflated, so a hostile or
// broken archive cannot balloon in memory.

export function unzipSingle(zip: Uint8Array, maxUncompressed: number): Buffer {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  // End of central directory: signature 0x06054b50, within the last 64 KB + 22 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new UpstreamError('not a zip file', 'parse');
  const entries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entries !== 1 || cdOffset + 46 > buf.length) throw new UpstreamError('unexpected zip layout', 'parse');
  if (buf.readUInt32LE(cdOffset) !== 0x02014b50) throw new UpstreamError('bad zip directory', 'parse');
  const method = buf.readUInt16LE(cdOffset + 10);
  const compressed = buf.readUInt32LE(cdOffset + 20);
  const size = buf.readUInt32LE(cdOffset + 24);
  const local = buf.readUInt32LE(cdOffset + 42);
  if (size > maxUncompressed) throw new UpstreamError('archive too large', 'size');
  if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new UpstreamError('bad zip entry', 'parse');
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  if (start + compressed > buf.length) throw new UpstreamError('truncated zip', 'parse');
  const data = buf.subarray(start, start + compressed);
  if (method === 0) return Buffer.from(data);
  if (method !== 8) throw new UpstreamError('unsupported zip compression', 'parse');
  try {
    return inflateRawSync(data, { maxOutputLength: maxUncompressed });
  } catch {
    throw new UpstreamError('could not decompress', 'parse');
  }
}
