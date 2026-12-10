import { StrictMode } from 'react';
import { setScriptUrlMaker } from './lib/trusted';
import { createRoot } from 'react-dom/client';
import { setTrustedTypesPolicy, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import '@fontsource/public-sans/400.css';
import '@fontsource/public-sans/500.css';
import '@fontsource/public-sans/600.css';
// Arabic glyphs only download when Arabic text is on the page (unicode-range).
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import './styles/app.css';
import { Gate } from './Gate';
import { captureInstallPrompt } from './lib/push';

// The page enforces Trusted Types, so nothing can write HTML into the DOM
// unless it goes through a policy. This is the only policy, and it allows
// exactly one thing: starting MapLibre's worker from our own origin. It never
// creates HTML, because nothing in Marsad needs to.
declare global {
  interface Window {
    trustedTypes?: {
      createPolicy(
        name: string,
        rules: { createHTML?: (s: string) => string; createScriptURL?: (s: string) => string },
      ): { createHTML(s: string): unknown; createScriptURL(s: string): unknown };
    };
  }
}

let scriptUrl = (u: string) => u;

if (window.trustedTypes) {
  const policy = window.trustedTypes.createPolicy('marsad-map', {
    createHTML: () => {
      throw new TypeError('Marsad does not create HTML from strings');
    },
    createScriptURL: (url: string) => {
      const u = new URL(url, window.location.href);
      if (u.origin !== window.location.origin) throw new TypeError(`Blocked script URL ${url}`);
      return u.href;
    },
  });
  setTrustedTypesPolicy(policy as Parameters<typeof setTrustedTypesPolicy>[0]);
  scriptUrl = (u) => policy.createScriptURL(u) as string;
  setScriptUrlMaker(scriptUrl);
}

setWorkerUrl(new URL(workerUrl, window.location.href).href);

// Installable app and push alerts. Production only: in development Vite
// serves files the worker should not cache.
captureInstallPrompt();
if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(scriptUrl('/sw.js'), { scope: '/', updateViaCache: 'none' })
      .catch(() => {
        /* the app works the same without it, minus offline and push */
      });
  });
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Gate />
    </StrictMode>,
  );
}
