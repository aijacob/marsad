import { cameraRecord } from './sources/cameras.js';
import { fetchBytes, UpstreamError } from './upstream.js';

// Live video from Caltrans and DelDOT cameras (both Wowza HLS), relayed
// through this server.
//
// The browser asks for a camera by id and gets back a playlist this server
// wrote itself. Every line of the publisher's playlist is checked against a
// short list of HLS tags, and every segment name against one exact shape,
// before it is passed on. A segment can only be fetched if it is in the
// playlist this server last saw for that camera, so the relay cannot be
// pointed at anything else on the publisher's host, let alone anywhere else.
// Many viewers of one camera cost the publisher one stream.

const PLAYLIST_TYPES = ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'];
const SEGMENT_TYPES = ['video/mp2t', 'video/mpeg', 'application/octet-stream', 'binary/octet-stream'];
const CHUNKLIST = /^chunklist_w[0-9]{1,12}\.m3u8$/;
const SEGMENT = /^media_w[0-9]{1,12}_[0-9]{1,12}\.ts$/;
const KEEP_TAG = /^#(EXTM3U|EXT-X-VERSION:[0-9]{1,2}|EXT-X-TARGETDURATION:[0-9]{1,3}|EXT-X-MEDIA-SEQUENCE:[0-9]{1,12}|EXT-X-DISCONTINUITY-SEQUENCE:[0-9]{1,12}|EXT-X-DISCONTINUITY|EXTINF:[0-9]{1,3}(\.[0-9]{1,6})?,)$/;

/** No more than this many different cameras streaming through the server at once. */
export const MAX_LIVE = 24;
const IDLE = 90_000;
const PLAYLIST_TTL = 2_500;
const SEGMENT_TTL = 90_000;
const MAX_SEGMENT = 6 * 1024 * 1024;

interface Stream {
  base: string;
  chunklist?: string;
  resolvedAt: number;
  playlist?: { text: string; at: number };
  allowed: Set<string>;
  segments: Map<string, { bytes: Uint8Array; at: number }>;
  pending: Map<string, Promise<Uint8Array>>;
  usedAt: number;
}

const streams = new Map<string, Stream>();

export class LiveBusy extends Error {}

function sweep(now: number): void {
  for (const [id, s] of streams) if (now - s.usedAt > IDLE) streams.delete(id);
}

function streamFor(id: string, now = Date.now()): Stream {
  sweep(now);
  const existing = streams.get(id);
  if (existing) {
    existing.usedAt = now;
    return existing;
  }
  const record = cameraRecord(id);
  if (!record?.streamUrl) throw new UpstreamError('no live video for this camera', 'blocked');
  if (streams.size >= MAX_LIVE) throw new LiveBusy('too many live cameras at once');
  const s: Stream = {
    base: record.streamUrl.slice(0, -'playlist.m3u8'.length),
    resolvedAt: 0,
    allowed: new Set(),
    segments: new Map(),
    pending: new Map(),
    usedAt: now,
  };
  streams.set(id, s);
  return s;
}

/** Pick the media playlist out of a Wowza master playlist. */
export function pickChunklist(master: string): string | undefined {
  const lines = master.split(/\r?\n/).map((l) => l.trim());
  if (lines[0] !== '#EXTM3U') return undefined;
  return lines.find((l) => l && !l.startsWith('#') && CHUNKLIST.test(l));
}

/**
 * Rebuild a media playlist from the publisher's, keeping only known tags and
 * segment names of one exact shape. Returns the new text and the segments in it.
 */
export function cleanPlaylist(text: string): { text: string; segments: string[] } | undefined {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U' || lines.length > 200) return undefined;
  const out: string[] = [];
  const segments: string[] = [];
  let pendingInf: string | undefined;
  for (const line of lines) {
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-ENDLIST')) continue;
      if (!KEEP_TAG.test(line)) continue;
      if (line.startsWith('#EXTINF:')) pendingInf = line;
      else out.push(line);
      continue;
    }
    if (!pendingInf || !SEGMENT.test(line)) {
      pendingInf = undefined;
      continue;
    }
    out.push(pendingInf, `seg/${line}`);
    segments.push(line);
    pendingInf = undefined;
  }
  if (!segments.length || segments.length > 30) return undefined;
  return { text: `${out.join('\n')}\n`, segments };
}

async function fetchPlaylist(url: string): Promise<string> {
  const { bytes } = await fetchBytes(url, { maxBytes: 16 * 1024, timeoutMs: 6_000, accept: PLAYLIST_TYPES });
  return new TextDecoder().decode(bytes);
}

export async function livePlaylist(id: string): Promise<string> {
  const now = Date.now();
  const s = streamFor(id, now);
  if (s.playlist && now - s.playlist.at < PLAYLIST_TTL) return s.playlist.text;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!s.chunklist || now - s.resolvedAt > 10 * 60_000 || attempt > 0) {
      const chunk = pickChunklist(await fetchPlaylist(`${s.base}playlist.m3u8`));
      if (!chunk) throw new UpstreamError('unexpected playlist', 'parse');
      s.chunklist = chunk;
      s.resolvedAt = now;
    }
    try {
      const cleaned = cleanPlaylist(await fetchPlaylist(`${s.base}${s.chunklist}`));
      if (!cleaned) throw new UpstreamError('unexpected playlist', 'parse');
      // Keep the previous names allowed too, so a viewer a little behind still works.
      s.allowed = new Set([...[...s.allowed].slice(-10), ...cleaned.segments]);
      s.playlist = { text: cleaned.text, at: now };
      return cleaned.text;
    } catch (err) {
      // Wowza session names expire; ask for a new one once.
      if (attempt === 0 && err instanceof UpstreamError && err.kind === 'http') continue;
      throw err;
    }
  }
  throw new UpstreamError('no playlist', 'http');
}

export function isSegmentName(name: string): boolean {
  return SEGMENT.test(name);
}

export async function liveSegment(id: string, name: string): Promise<Uint8Array> {
  if (!SEGMENT.test(name)) throw new UpstreamError('bad segment', 'blocked');
  const now = Date.now();
  const s = streams.get(id);
  if (!s || !s.allowed.has(name)) throw new UpstreamError('segment not in the current playlist', 'blocked');
  s.usedAt = now;
  const hit = s.segments.get(name);
  if (hit && now - hit.at < SEGMENT_TTL) return hit.bytes;
  const running = s.pending.get(name);
  if (running) return running;

  const job = (async () => {
    const { bytes } = await fetchBytes(`${s.base}${name}`, { maxBytes: MAX_SEGMENT, timeoutMs: 10_000, accept: SEGMENT_TYPES });
    // MPEG transport stream: 188-byte packets, each starting with 0x47.
    if (bytes.length < 188 || bytes.length % 188 !== 0 || bytes[0] !== 0x47 || bytes[188 % bytes.length] !== 0x47) {
      throw new UpstreamError('not a video segment', 'type');
    }
    for (const [k, v] of s.segments) if (now - v.at > SEGMENT_TTL) s.segments.delete(k);
    s.segments.set(name, { bytes, at: Date.now() });
    return bytes;
  })();
  s.pending.set(name, job);
  try {
    return await job;
  } finally {
    s.pending.delete(name);
  }
}

/** Test hook. */
export function _resetLive(): void {
  streams.clear();
}
