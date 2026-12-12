import { apiKeys, cameraKeyHeaders } from './apikeys';
import type { GeoImage } from '../../shared/geo';
import type {
  Aircraft,
  AuroraForecast,
  Camera,
  GeoEvent,
  Health,
  LayerResponse,
  RadarFrame,
  Satellite,
  NewsItem,
  Ship,
  SpaceWeather,
} from '../../shared/types';

export interface ServerConfig {
  personalCameraOrigins: string[];
  radar: boolean;
  ships: boolean;
  news: boolean;
  /** Windy webcams, when the server has a key */
  webcams?: boolean;
  /** sources a person can unlock with their own keys */
  ownKeys?: string[];
  /** VAPID public key when the server sends push alerts, otherwise null */
  push: string | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function get<T>(path: string, signal?: AbortSignal, extra: Record<string, string> = {}): Promise<T> {
  const res = await fetch(path, {
    signal,
    credentials: 'omit',
    cache: 'no-cache',
    referrerPolicy: 'no-referrer',
    headers: { accept: 'application/json', ...extra },
  });
  const type = res.headers.get('content-type') ?? '';
  if (!type.startsWith('application/json')) throw new ApiError('The server sent something unexpected', res.status);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ApiError('The server sent something unreadable', res.status);
  }
  if (!res.ok) {
    const msg =
      body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
        ? body.error
        : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status);
  }
  return body as T;
}

export const api = {
  health: (s?: AbortSignal) => get<Health>('/api/health', s),
  earthquakes: (s?: AbortSignal) => get<LayerResponse<GeoEvent>>('/api/layers/earthquakes', s),
  tsunami: (s?: AbortSignal) => get<LayerResponse<GeoEvent>>('/api/layers/tsunami', s),
  ships: (s?: AbortSignal) => get<LayerResponse<Ship>>('/api/layers/ships', s),
  news: (s?: AbortSignal) => get<LayerResponse<NewsItem>>('/api/layers/news', s),
  events: (s?: AbortSignal) => get<LayerResponse<GeoEvent>>('/api/layers/events', s),
  alerts: (s?: AbortSignal) => get<LayerResponse<GeoEvent>>('/api/layers/alerts', s),
  weather: (s?: AbortSignal) => get<LayerResponse<GeoEvent>>('/api/layers/weather', s),
  cameras: (s?: AbortSignal) => get<LayerResponse<Camera>>('/api/layers/cameras', s),
  satellites: (s?: AbortSignal) => get<LayerResponse<Satellite>>('/api/layers/satellites', s),
  aurora: (s?: AbortSignal) => get<LayerResponse<AuroraForecast>>('/api/layers/aurora', s),
  radar: (s?: AbortSignal) => get<LayerResponse<RadarFrame>>('/api/layers/radar', s),
  geo: (s?: AbortSignal) => get<LayerResponse<GeoImage>>('/api/layers/live', s),
  config: (s?: AbortSignal) => get<ServerConfig>('/api/config', s),
  space: (s?: AbortSignal) => get<LayerResponse<SpaceWeather>>('/api/layers/space', s),
  aircraft: (box: [number, number, number, number], s?: AbortSignal) => {
    const [w, so, e, n] = box.map((v) => v.toFixed(3));
    return get<LayerResponse<Aircraft> & { partial?: boolean }>(
      `/api/aircraft?w=${w}&s=${so}&e=${e}&n=${n}`,
      s,
    );
  },
  /** Windy webcams in a box, with the person's own Windy key when they have added one. */
  webcams: (box: [number, number, number, number], s?: AbortSignal) => {
    const [w, so, e, n] = box.map((v) => v.toFixed(3));
    const key = apiKeys().windy;
    return get<LayerResponse<Camera> & { partial?: boolean }>(`/api/webcams?w=${w}&s=${so}&e=${e}&n=${n}`, s, key ? { 'x-windy-key': key } : {});
  },
  /** Road cameras unlocked with the person's own 511 and QLDTraffic keys. */
  ownCameras: (s?: AbortSignal) => get<{ items: Camera[]; errors: Record<string, string> }>('/api/cameras/own', s, cameraKeyHeaders()),
};

/** Push sign-up calls. The body is the browser's own subscription. */
export async function pushCall(
  action: 'subscribe' | 'unsubscribe' | 'test',
  sub: PushSubscriptionJSON,
  level?: 'severe' | 'tsunami',
): Promise<void> {
  const body = JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: sub.keys?.p256dh, auth: sub.keys?.auth }, level });
  const res = await fetch(`/api/push/${action}`, {
    method: 'POST',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body,
  });
  if (res.ok) return;
  let msg = `Request failed (${res.status})`;
  try {
    const b = (await res.json()) as { error?: unknown };
    if (typeof b.error === 'string') msg = b.error;
  } catch {
    /* keep the generic message */
  }
  throw new ApiError(msg, res.status);
}

export function cameraLiveUrl(id: string): string {
  return `/api/cameras/${encodeURIComponent(id)}/live.m3u8`;
}

export function cameraImageUrl(id: string, bust: number): string {
  return `/api/cameras/${encodeURIComponent(id)}.jpg?v=${bust}`;
}
