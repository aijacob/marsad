import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Subresource Integrity: every script and stylesheet tag in the built page
 * carries a SHA-384 hash of the exact file, so the browser refuses to run a
 * file that was changed after the build (on disk, in a cache or by a proxy).
 */
function subresourceIntegrity(): Plugin {
  return {
    name: 'marsad-sri',
    apply: 'build',
    enforce: 'post',
    // Runs after every file is on disk, so the hashes are of the exact
    // bytes that will be served, after every other plugin has finished.
    writeBundle(options) {
      const dir = options.dir!;
      const indexPath = path.join(dir, 'index.html');
      const html = readFileSync(indexPath, 'utf8');
      const out = html.replace(
        /<(script|link)\b([^>]*?)\s(src|href)="(\/assets\/[^"]+)"([^>]*)>/g,
        (tag, el: string, before: string, attr: string, url: string, after: string) => {
          if (el === 'link' && !/rel="(stylesheet|modulepreload)"/.test(before + after)) return tag;
          const file = path.join(dir, url);
          const h = `sha384-${createHash('sha384').update(readFileSync(file)).digest('base64')}`;
          const cors = /\bcrossorigin\b/.test(before + after) ? '' : ' crossorigin="anonymous"';
          return `<${el}${before} ${attr}="${url}" integrity="${h}"${cors}${after}>`;
        },
      );
      if (!out.includes('integrity=')) throw new Error('SRI: no script or stylesheet tags were found');
      writeFileSync(indexPath, out);
    },
  };
}

export default defineConfig({
  root: 'client',
  publicDir: 'public',
  plugins: [react(), subresourceIntegrity()],
  build: {
    outDir: '../dist/client',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    // The preload polyfill writes into the DOM in ways Trusted Types blocks,
    // and every browser we support has native modulepreload anyway.
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 2000,
  },
  // The vision worker is an ES module (MediaPipe's loader is one).
  worker: { format: 'es', rollupOptions: { output: { entryFileNames: 'assets/[name]-[hash].js' } } },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000' },
  },
});
