// Argon2id, the memory-hard password hash. In the browser it runs in its own
// worker (hash-wasm, WebAssembly), which is the only other place besides the
// vision worker allowed to compile WebAssembly; the page itself cannot. In
// tests it runs directly.

import { scriptUrl } from './trusted';

let worker: Worker | null = null;
let next = 1;
const waiting = new Map<number, { resolve(v: Uint8Array): void; reject(e: Error): void }>();

async function direct(secret: Uint8Array, salt: Uint8Array, memoryKiB: number, passes: number): Promise<Uint8Array> {
  const { argon2id: run } = await import('hash-wasm');
  return run({ password: secret, salt, parallelism: 1, iterations: passes, memorySize: memoryKiB, hashLength: 64, outputType: 'binary' });
}

export async function argon2id(secret: Uint8Array, salt: Uint8Array, memoryKiB: number, passes: number): Promise<Uint8Array> {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return direct(secret, salt, memoryKiB, passes);
  if (!worker) {
    const { default: url } = await import('./kdf-worker.ts?worker&url');
    worker = new Worker(scriptUrl(new URL(url, window.location.href).href), { type: 'module', name: 'marsad-kdf' });
    worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; out?: Uint8Array; error?: string }>) => {
      const w = waiting.get(ev.data.id);
      if (!w) return;
      waiting.delete(ev.data.id);
      if (ev.data.ok && ev.data.out) w.resolve(ev.data.out);
      else w.reject(new Error(ev.data.error ?? 'key derivation failed'));
    };
    worker.onerror = () => {
      for (const w of waiting.values()) w.reject(new Error('key derivation failed'));
      waiting.clear();
      worker = null;
    };
  }
  const id = next++;
  return new Promise<Uint8Array>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker!.postMessage({ id, secret, salt, memoryKiB, passes });
  });
}
