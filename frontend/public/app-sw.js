/* Kronizen app shell service worker (no build step, static file).
 *
 * Strategy (offline-first shell, network-first data):
 * - Precache the app shell on install: document, manifest, icons.
 * - Navigations: network first and refresh the cached shell, falling back
 *   to it only offline.
 * - Hashed JS/CSS: cache-first only when the cached response really is
 *   JS/CSS. A stale shell can request a deleted chunk and an SPA fallback
 *   may answer HTML; never cache that HTML as a module, and retry the
 *   network bypassing HTTP cache before giving up.
 * - Other same-origin static assets: stale-while-revalidate.
 * - Everything else (API, websockets, cross-origin): network only.
 * - Versioned cache; old caches are purged on activate.
 */

const VERSION = 'kryzen-shell-v4';
const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

function isStaticAsset(url) {
  return (
    /\.(js|css|woff2?|ttf|png|jpe?g|gif|svg|ico|webp|avif)$/i.test(url.pathname) ||
    url.pathname.startsWith('/assets/')
  );
}

function isCodeAsset(url) {
  return /\.(?:js|css)$/i.test(url.pathname);
}

function hasExpectedCodeType(url, response) {
  if (!response || !response.ok) return false;
  const type = (response.headers.get('content-type') || '').toLowerCase();
  if (url.pathname.endsWith('.js')) {
    return type.includes('javascript') || type.includes('ecmascript');
  }
  if (url.pathname.endsWith('.css')) return type.includes('text/css');
  return true;
}

async function fetchCodeAsset(request, url) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(request);
  if (hit && hasExpectedCodeType(url, hit)) return hit;
  if (hit) await cache.delete(request);

  let fresh = await fetch(request);
  if (!hasExpectedCodeType(url, fresh)) {
    // The first answer may be an SPA HTML fallback for a deleted hashed
    // chunk. Retry once bypassing HTTP cache; the document-level recovery
    // handles the still-stale shell if this also fails.
    fresh = await fetch(request, { cache: 'reload' });
  }
  if (hasExpectedCodeType(url, fresh)) {
    await cache.put(request, fresh.clone());
  }
  return fresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return;

  if (request.mode === 'navigate') {
    // Phase 19 cold start: a waking free-tier server can hang the
    // navigation for ~a minute while a cached shell sits unused. Race the
    // network against 800ms (Phase 44 instant paint from cache); on timeout serve the cached shell (the in-app
    // waking notice covers the API wait) and keep refreshing the cache in
    // the background. No cached shell -> wait for the network as before.
    const network = fetch(request).then(async (response) => {
      if (response && response.ok) {
        const cache = await caches.open(VERSION);
        await cache.put('/index.html', response.clone());
      }
      return response;
    });
    event.waitUntil(network.catch(() => {}));
    event.respondWith(
      Promise.race([
        network,
        new Promise((resolve) => setTimeout(() => resolve(null), 800)),
      ]).then(async (response) => {
        if (response) return response;
        const cached = await caches.match('/index.html');
        return cached || network;
      }).catch(() => caches.match('/index.html')),
    );
    return;
  }

  if (isCodeAsset(url)) {
    event.respondWith(fetchCodeAsset(request, url));
    return;
  }

  if (isStaticAsset(url)) {
    event.respondWith(
      caches.match(request).then((hit) => {
        const fresh = fetch(request).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((cache) => cache.put(request, copy));
          }
          return res;
        });
        return hit || fresh;
      }),
    );
  }
});
