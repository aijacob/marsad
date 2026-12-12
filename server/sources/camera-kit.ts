import type { Camera } from '../../shared/types.js';
import { isLat, isLon } from '../sanitize.js';
import { nullIsland } from '../validate.js';

// Shared pieces for the camera providers.

export interface CameraRecord extends Camera {
  /** the still, checked against an exact host and path; absent for video-only cameras */
  imageUrl?: string;
  /** Wowza HLS playlist, checked against an exact host and path */
  streamUrl?: string;
  /** refuse a still older than this, ms, when the publisher dates its images */
  maxAge?: number;
  /** the publisher's video needs re-encoding before browsers can play it */
  reencode?: boolean;
}

export interface Provider {
  key: string;
  publisher: string;
  /** how long a catalogue stays good before it is fetched again */
  ttl: number;
  /** false when the provider needs a key the operator has not set */
  enabled?: () => boolean;
  load(): Promise<{ items: CameraRecord[]; rejected: number }>;
}

/** An https address on exactly this host, with a path of exactly this shape, and nothing else. */
export function checkUrl(value: string, host: string, path: RegExp): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.hostname !== host) return undefined;
  if (url.search || url.hash || url.username || url.password || url.port) return undefined;
  return path.test(url.pathname) ? url.toString() : undefined;
}

export function located(lat: unknown, lon: unknown): lat is number {
  return isLat(lat) && isLon(lon) && !nullIsland(lat as number, lon as number);
}
