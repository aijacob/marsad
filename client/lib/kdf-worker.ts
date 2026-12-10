/// <reference lib="webworker" />
// Runs Argon2id off the main thread. Served with a policy that allows
// WebAssembly; it has no network access beyond this site and keeps nothing.
import { argon2id } from 'hash-wasm';

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = async (ev: MessageEvent<{ id: number; secret: Uint8Array; salt: Uint8Array; memoryKiB: number; passes: number }>) => {
  const { id, secret, salt, memoryKiB, passes } = ev.data;
  try {
    const out = await argon2id({ password: secret, salt, parallelism: 1, iterations: passes, memorySize: memoryKiB, hashLength: 64, outputType: 'binary' });
    secret.fill(0);
    self.postMessage({ id, ok: true, out }, [out.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
