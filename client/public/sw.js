// Marsad service worker: makes the app installable, keeps the shell
// working offline, and shows push alerts. It never touches /api/ requests,
// so live data always comes from the network or not at all.

const SHELL = 'marsad-shell-v3';
const META = 'marsad-meta';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/badge-96.png']))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== META).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Built files have content hashes in their names, so a cached copy is
  // always the right one.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(SHELL).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) c.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  // Pages: network first, the saved shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(SHELL).then((c) => c.put('/', res.clone()));
          return res;
        })
        .catch(() => caches.match('/')),
    );
  }
});

// --- language for alerts ------------------------------------------------------------
// The page tells the worker which language it shows, so alerts read the same.

self.addEventListener('message', (event) => {
  const data = event.data;
  if (event.origin && event.origin !== self.location.origin) return;
  if (data && data.type === 'lang' && (data.lang === 'en' || data.lang === 'ar')) {
    event.waitUntil(caches.open(META).then((c) => c.put('/__lang', new Response(data.lang))));
  }
});

async function language() {
  try {
    const hit = await (await caches.open(META)).match('/__lang');
    return hit ? await hit.text() : 'en';
  } catch {
    return 'en';
  }
}

const AR_TITLES = [
  [/^M([0-9.]+) earthquake$/, (m) => `زلزال بقوة ${m[1]}`],
  [/^Tsunami warning, M([0-9.]+)$/, (m) => `إنذار تسونامي، زلزال بقوة ${m[1]}`],
  [/^Tsunami threat, M([0-9.]+)$/, (m) => `خطر تسونامي، زلزال بقوة ${m[1]}`],
  [/^Tsunami advisory, M([0-9.]+)$/, (m) => `تنبيه تسونامي، زلزال بقوة ${m[1]}`],
  [/^Tsunami watch, M([0-9.]+)$/, (m) => `مراقبة تسونامي، زلزال بقوة ${m[1]}`],
  [/^Tsunami (warning|threat|advisory|watch)$/, () => 'تحذير تسونامي'],
  [/^Tropical cyclone (.+)$/, (m) => `إعصار مداري ${m[1]}`],
  [/^Tropical storm (.+)$/i, (m) => `عاصفة استوائية ${m[1]}`],
  [/^Typhoon (.+)$/i, (m) => `إعصار ${m[1]}`],
  [/^Hurricane (.+)$/i, (m) => `إعصار ${m[1]}`],
  [/^Wildfire, ([0-9,]+) ha$/, (m) => `حريق غابات، ${m[1]} هكتار`],
  [/^Volcanic eruption, (.+)$/, (m) => `ثوران بركاني، ${m[1]}`],
  [/^Flood$/, () => 'فيضان'],
  [/^Drought$/, () => 'جفاف'],
  [/^Earthquake$/, () => 'زلزال'],
  [/^Test alert from Marsad$/, () => 'تنبيه تجريبي من مرصد'],
];

function arabicTitle(title) {
  for (const [re, fn] of AR_TITLES) {
    const m = title.match(re);
    if (m) return fn(m);
  }
  return title;
}

// --- push ---------------------------------------------------------------------------

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let a;
      try {
        a = event.data ? event.data.json() : null;
      } catch {
        a = null;
      }
      if (!a || typeof a.title !== 'string') return;
      const ar = (await language()) === 'ar';
      const title = String(ar ? arabicTitle(a.title) : a.title).slice(0, 120);
      const body = ar
        ? a.id && String(a.id).startsWith('test:')
          ? 'التنبيهات تعمل على هذا الجهاز.'
          : 'تقرير مؤكد. اضغط لفتحه على الخريطة.'
        : String(a.body || '').slice(0, 300);
      await self.registration.showNotification(title, {
        body,
        tag: String(a.id || 'marsad').slice(0, 100),
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        lang: ar ? 'ar' : 'en',
        dir: ar ? 'rtl' : 'ltr',
        requireInteraction: Boolean(a.tsunami),
        data: { id: typeof a.id === 'string' ? a.id : '' },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const id = event.notification.data && event.notification.data.id;
  const target = id && !id.startsWith('test:') ? `/#e=${encodeURIComponent(id)}` : '/';
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of wins) {
        if (new URL(w.url).origin === self.location.origin) {
          await w.focus();
          if (id) w.postMessage({ type: 'open-event', id });
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});
