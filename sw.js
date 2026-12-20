const REDPEN_CACHE = 'redpen-offline-2026-12-20-13';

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
  './src/boot.js',
  './src/cases.js',
  './src/correction.js',
  './src/demo.js',
  './src/exporters.js',
  './src/file-fallback.js',
  './src/radar.js',
  './src/scoring.js',
  './src/storage.js',
  './src/taxonomy.js'
];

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

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(REDPEN_CACHE);
    const key = canonicalRequest(request);
    try {
      const fresh = await fetch(new Request(request, { cache: 'reload' }));
      if (fresh && fresh.ok && fresh.type === 'basic') {
        await cache.put(key, fresh.clone());
      }
      return fresh;
    } catch (networkError) {
      const cached = await cache.match(key, { ignoreSearch: true });
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const shell = await cache.match('./index.html');
        if (shell) return shell;
      }
      throw networkError;
    }
  })());
});
