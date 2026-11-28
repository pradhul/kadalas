/* Kadalas service worker — placeholders replaced at build time by prepare-web-dist.mjs */
/* eslint-disable no-restricted-globals */
const CACHE_VERSION = '__CACHE_VERSION__';
const SHELL_CACHE = `kadalas-shell-${CACHE_VERSION}`;
const ASSET_CACHE = `kadalas-assets-${CACHE_VERSION}`;
const PRECACHE_URLS = __PRECACHE_URLS__;

const GOOGLE_HOST_RE =
  /(^|\.)googleapis\.com$|(^|\.)gstatic\.com$|(^|\.)google\.com$|(^|\.)accounts\.google\.com$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await cache.addAll(PRECACHE_URLS);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (!key.startsWith('kadalas-')) return undefined;
          if (key === SHELL_CACHE || key === ASSET_CACHE) return undefined;
          return caches.delete(key);
        }),
      );
      await self.clients.claim();
    })(),
  );
});

function isGoogleApi(url) {
  return GOOGLE_HOST_RE.test(url.hostname);
}

function hasAuthorization(request) {
  return request.headers.has('Authorization') || request.headers.has('authorization');
}

function isNavigation(request) {
  return request.mode === 'navigate' || (request.method === 'GET' && request.headers.get('accept')?.includes('text/html'));
}

function isStaticAsset(url) {
  return /\.(?:js|css|woff2?|ttf|otf|png|jpg|jpeg|webp|svg|ico|map)$/i.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never cache Google APIs / OAuth / anything with Authorization
  if (isGoogleApi(url) || hasAuthorization(request) || /oauth2/i.test(url.pathname + url.search)) {
    return;
  }

  // Only same-origin for caching strategies
  if (url.origin !== self.location.origin) return;

  if (isNavigation(request)) {
    event.respondWith(networkFirstHtml(request));
    return;
  }

  if (isStaticAsset(url) || url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(cacheFirst(request));
  }
});

async function networkFirstHtml(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) {
      cache.put(request, fresh.clone()).catch(() => undefined);
      // Also keep a generic shell copy for offline SPA routes
      cache.put(new Request('/'), fresh.clone()).catch(() => undefined);
      cache.put(new Request('/index.html'), fresh.clone()).catch(() => undefined);
    }
    return fresh;
  } catch {
    const cached =
      (await cache.match(request)) ||
      (await cache.match('/index.html')) ||
      (await cache.match('/')) ||
      (await cache.match(PRECACHE_URLS.find((u) => u.includes('index.html')) || '/index.html'));
    if (cached) return cached;
    return new Response('Kadalas is offline. Reconnect to load the app.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(ASSET_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) {
      cache.put(request, fresh.clone()).catch(() => undefined);
    }
    return fresh;
  } catch (err) {
    const shell = await caches.open(SHELL_CACHE);
    const fallback = await shell.match(request);
    if (fallback) return fallback;
    throw err;
  }
}

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
