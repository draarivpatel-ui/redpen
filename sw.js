const REDPEN_CACHE = 'redpen-offline-2026-12-28-12';

const PRECACHE_URLS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './assets/brand.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/maskable-192.png',
  './assets/icons/maskable-512.png',
  './assets/fonts/ibm-plex-sans-latin.woff2',
  './assets/fonts/ibm-plex-sans-latin-ext.woff2',
  './assets/fonts/ibm-plex-mono-400-latin.woff2',
  './assets/fonts/ibm-plex-mono-400-latin-ext.woff2',
  './assets/fonts/ibm-plex-mono-500-latin.woff2',
  './assets/fonts/ibm-plex-mono-500-latin-ext.woff2',
  './assets/fonts/source-serif-4-latin.woff2',
  './assets/fonts/source-serif-4-latin-ext.woff2',
  './src/app.js',
  './src/author-panel.js',
  './src/boot.js',
  './src/cases.js',
  './src/class-insight.js',
  './src/class-panel.js',
  './src/correction.js',
  './src/custom-cases.js',
  './src/demo.js',
  './src/exporters.js',
  './src/file-fallback.js',
  './src/panel-dom.js',
  './src/radar.js',
  './src/scoring.js',
  './src/storage.js',
  './src/taxonomy.js'
];

// Longest wait for the origin before the cached copy is served instead.
const NETWORK_TIMEOUT_MS = 3000;

// After the origin fails or stalls, the cache is served first for this long. A stalled
// origin then costs one bounded wait per page load instead of one wait per file.
const ORIGIN_RETRY_DELAY_MS = 30000;

let originTroubledUntil = 0;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(REDPEN_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith('redpen-offline-') && key !== REDPEN_CACHE)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

function canonicalRequest(request) {
  const url = new URL(request.url);
  url.search = '';
  url.hash = '';
  return new Request(url.href, { method: 'GET' });
}

function markOriginTroubled() {
  originTroubledUntil = Date.now() + ORIGIN_RETRY_DELAY_MS;
}

// Asks the origin, bypassing the HTTP cache, and gives up when the origin stalls.
function fetchFromOrigin(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  return fetch(new Request(request, { cache: 'reload', signal: controller.signal }))
    .finally(() => clearTimeout(timer));
}

async function cachedCopyOrOrigin(event) {
  const { request } = event;
  const cache = await caches.open(REDPEN_CACHE);
  const key = canonicalRequest(request);
  const cached = await cache.match(key);
  if (cached && Date.now() < originTroubledUntil) return cached;
  try {
    const fresh = await fetchFromOrigin(request);
    if (fresh && fresh.ok) {
      // A quota or serialization failure inside cache.put must not discard a perfectly good
      // fresh response. The put gets its own try/catch so the fresh copy is still served.
      if (fresh.type === 'basic') {
        try {
          await cache.put(key, fresh.clone());
        } catch (_) {
          // The fresh response is still returned; only the cache update was skipped.
        }
      }
      return fresh;
    }
    if (cached) {
      markOriginTroubled();
      return cached;
    }
    return fresh;
  } catch (networkError) {
    if (cached) {
      markOriginTroubled();
      return cached;
    }
    if (request.mode === 'navigate') {
      const shell = await cache.match('./index.html');
      if (shell) return shell;
    }
    throw networkError;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;
  event.respondWith(cachedCopyOrOrigin(event));
});
