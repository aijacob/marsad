import { pushCall } from './api';

// Installing the app and push alerts. The service worker lives at /sw.js;
// main.tsx registers it. Push needs three things: a browser that supports
// it, a server with VAPID keys, and the person saying yes. On iPhone and
// iPad it also needs the app added to the Home Screen first.

export type PushStatus =
  | 'unsupported'
  | 'needs-install'
  | 'server-off'
  | 'denied'
  | 'off'
  | 'on';

interface BeforeInstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPrompt | null = null;
const listeners = new Set<() => void>();

/** Called once from main.tsx, before React renders. */
export function captureInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPrompt;
    for (const fn of listeners) fn();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    for (const fn of listeners) fn();
  });
}

export function onInstallChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function isInstalled(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
}

export function isAppleMobile(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function canPromptInstall(): boolean {
  return deferred !== null;
}

export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  const d = deferred;
  deferred = null;
  await d.prompt();
  const choice = await d.userChoice;
  for (const fn of listeners) fn();
  return choice.outcome === 'accepted';
}

export function pushSupported(): boolean {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const bin = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ?? null;
}

export async function pushStatus(serverKey: string | null | undefined): Promise<PushStatus> {
  if (!pushSupported()) return isAppleMobile() && !isInstalled() ? 'needs-install' : 'unsupported';
  if (isAppleMobile() && !isInstalled()) return 'needs-install';
  if (!serverKey) return 'server-off';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return 'off';
  return sameKey(sub.options.applicationServerKey, keyBytes(serverKey)) ? 'on' : 'off';
}

/** Ask permission, subscribe this browser, and tell the server which alerts it wants. */
export async function subscribePush(serverKey: string, level: 'severe' | 'tsunami'): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notifications were not allowed.');
  const reg = await navigator.serviceWorker.ready;
  const key = keyBytes(serverKey);
  let sub = await reg.pushManager.getSubscription();
  // A subscription made for a different server key cannot receive our pushes.
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await pushCall('subscribe', sub.toJSON(), level);
}

export async function unsubscribePush(): Promise<void> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  try {
    await pushCall('unsubscribe', sub.toJSON());
  } finally {
    await sub.unsubscribe();
  }
}

export async function testPush(): Promise<void> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) throw new Error('Turn alerts on first.');
  await pushCall('test', sub.toJSON());
}
