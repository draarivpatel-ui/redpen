import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const ORIGIN = 'https://redpen.test';
const STALL_FIRE_MS = 15;

function assetVersion() {
  const match = HTML.match(/styles\.css\?v=([a-z0-9-]+)/i);
  assert.ok(match, 'index.html must reference a versioned stylesheet');
  return match[1];
}

function precacheUrls() {
  const block = SOURCE.match(/const PRECACHE_URLS = \[([\s\S]*?)\];/);
  assert.ok(block, 'sw.js must list its precached files');
  return Array.from(block[1].matchAll(/'([^']+)'/g), (match) => new URL(match[1], ORIGIN).href);
}

class OriginResponse {
  constructor(status, body, type = 'basic') {
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.type = type;
    this.body = body;
  }

  clone() {
    return new OriginResponse(this.status, this.body, this.type);
  }

  async text() {
    return this.body;
  }
}

// The request the worker sees. It accepts the navigate mode that browsers send for page loads
// and that the built in Node Request type rejects.
class WorkerRequest {
  constructor(input, init = {}) {
    const base = typeof input === 'string' ? { url: input } : input;
    this.url = base.url;
    this.method = init.method || base.method || 'GET';
    this.mode = init.mode || base.mode || 'cors';
    this.cache = init.cache || base.cache || 'default';
    this.signal = init.signal || base.signal || new AbortController().signal;
  }
}

function startWorker({ reply = () => new OriginResponse(200, 'fresh') } = {}) {
  const handlers = new Map();
  const stores = new Map();
  const armedTimeouts = [];
  const requested = [];
  let clock = 1700000000000;
  const sandbox = {
    URL,
    Request: WorkerRequest,
    AbortController,
    Date: { now: () => clock },
    setTimeout: (callback, ms) => {
      armedTimeouts.push(ms);
      return setTimeout(callback, STALL_FIRE_MS);
    },
    clearTimeout: (handle) => clearTimeout(handle),
    fetch: (request) => new Promise((resolve, reject) => {
      requested.push(request);
      request.signal.addEventListener('abort', () => reject(new Error('fetch aborted')));
      Promise.resolve().then(() => reply(request)).then(resolve, reject);
    }),
    caches: {
      open: async (name) => {
        if (!stores.has(name)) stores.set(name, new Map());
        const entries = stores.get(name);
        return {
          put: async (key, response) => {
            entries.set(key.url, response);
          },
          match: async (key) => entries.get(typeof key === 'string' ? new URL(key, ORIGIN).href : key.url) || undefined,
          addAll: async (urls) => {
            for (const url of urls) {
              const href = new URL(url, ORIGIN).href;
              const response = await sandbox.fetch(new WorkerRequest(href));
              if (!response.ok) throw new Error(`preload failed for ${url}`);
              entries.set(href, response);
            }
          }
        };
      },
      keys: async () => Array.from(stores.keys()),
      delete: async (name) => stores.delete(name)
    },
    self: {
      location: { origin: ORIGIN },
      registration: { scope: ORIGIN + '/' },
      addEventListener: (type, handler) => handlers.set(type, handler),
      skipWaiting: async () => {},
      clients: { claim: async () => {} }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'sw.js' });
  const cacheName = `redpen-offline-${assetVersion()}`;
  return {
    sandbox,
    handlers,
    stores,
    armedTimeouts,
    requested,
    cacheName,
    entries: () => stores.get(cacheName),
    advance: (ms) => {
      clock += ms;
    },
    async install() {
      const pending = [];
      handlers.get('install')({ waitUntil: (promise) => pending.push(promise) });
      await Promise.all(pending);
      requested.length = 0;
      armedTimeouts.length = 0;
    },
    async activate() {
      const pending = [];
      handlers.get('activate')({ waitUntil: (promise) => pending.push(promise) });
      await Promise.all(pending);
    },
    send(request) {
      const outcome = { responded: false, answer: null };
      handlers.get('fetch')({ request, respondWith: (promise) => Object.assign(outcome, { responded: true, answer: promise }) });
      return outcome;
    }
  };
}

test('install stores every listed file in the cache named after the asset version', async () => {
  const worker = startWorker();
  await worker.install();
  assert.deepEqual(await worker.sandbox.caches.keys(), [worker.cacheName]);
  const urls = precacheUrls();
  assert.ok(urls.length >= 20);
  for (const url of urls) {
    assert.ok(worker.entries().has(url), `precache is missing ${url}`);
  }
  assert.equal(worker.entries().size, urls.length);
});

test('the cache name matches the 2026-12-28-12 asset version across sw.js, index.html, and boot.js', () => {
  const expected = 'redpen-offline-2026-12-28-12';
  assert.ok(SOURCE.includes(`'${expected}'`), `sw.js does not name the cache ${expected}`);
  assert.ok(HTML.includes('styles.css?v=2026-12-28-12'), 'index.html does not version styles.css as 2026-12-28-12');
  assert.ok(HTML.includes('src/boot.js?v=2026-12-28-12'), 'index.html does not version boot.js as 2026-12-28-12');
  const boot = readFileSync(new URL('../src/boot.js', import.meta.url), 'utf8');
  assert.ok(boot.includes('src/app.js?v=2026-12-28-12'), 'boot.js does not version app.js as 2026-12-28-12');
});

test('install fails as a whole when one precached file cannot be fetched', async () => {
  const worker = startWorker({
    reply: (request) => (request.url.endsWith('/src/app.js') ? new OriginResponse(503, 'unavailable') : new OriginResponse(200, 'ok'))
  });
  await assert.rejects(worker.install(), /preload failed/);
});

test('activate deletes earlier Redpen caches and leaves other caches alone', async () => {
  const worker = startWorker();
  await worker.install();
  worker.stores.set('redpen-offline-2026-12-20-13', new Map());
  worker.stores.set('another-app-cache', new Map([['kept', new OriginResponse(200, 'kept')]]));
  await worker.activate();
  assert.deepEqual((await worker.sandbox.caches.keys()).sort(), ['another-app-cache', worker.cacheName].sort());
});

function warmedWorker() {
  let mode = 'cached';
  const reply = (request) => {
    if (mode === 'cached') return new OriginResponse(200, `cached ${new URL(request.url).pathname}`);
    if (mode === 'fresh') return new OriginResponse(200, `fresh ${new URL(request.url).pathname}`);
    if (mode === 'down') return new OriginResponse(503, 'origin unavailable');
    if (mode === 'opaque') return new OriginResponse(200, 'opaque body', 'opaque');
    if (mode === 'offline') throw new Error('offline');
    return new Promise(() => {});
  };
  return { worker: startWorker({ reply }), setMode: (value) => { mode = value; } };
}

test('a healthy origin answer is returned and kept in the cache', async () => {
  const { worker, setMode } = warmedWorker();
  await worker.install();
  setMode('fresh');
  const result = worker.send(new WorkerRequest(`${ORIGIN}/src/app.js?v=${assetVersion()}`));
  assert.equal(result.responded, true);
  assert.equal(await (await result.answer).text(), 'fresh /src/app.js');
  assert.equal(worker.requested.length, 1);
  assert.equal(worker.requested[0].cache, 'reload');
  assert.deepEqual(worker.armedTimeouts, [3000]);
  assert.equal((await worker.entries().get(`${ORIGIN}/src/app.js`).text()), 'fresh /src/app.js');
});

test('an origin error response is replaced by the cached copy and never overwrites it', async () => {
  const { worker, setMode } = warmedWorker();
  await worker.install();
  setMode('down');
  const result = worker.send(new WorkerRequest(`${ORIGIN}/src/app.js`));
  const response = await result.answer;
  assert.equal(await response.text(), 'cached /src/app.js');
  assert.equal((await worker.entries().get(`${ORIGIN}/src/app.js`).text()), 'cached /src/app.js');
});

test('an offline origin is replaced by the cached copy', async () => {
  const { worker, setMode } = warmedWorker();
  await worker.install();
  setMode('offline');
  const result = worker.send(new WorkerRequest(`${ORIGIN}/styles.css?v=${assetVersion()}`));
  assert.equal(await (await result.answer).text(), 'cached /styles.css');
});

test('a stalled origin is abandoned after the bounded wait and the cached copy is served', { timeout: 5000 }, async () => {
  const { worker, setMode } = warmedWorker();
  await worker.install();
  setMode('stall');
  const started = Date.now();
  const result = worker.send(new WorkerRequest(`${ORIGIN}/index.html`, { mode: 'navigate' }));
  const response = await result.answer;
  assert.equal(await response.text(), 'cached /index.html');
  assert.deepEqual(worker.armedTimeouts, [3000]);
  assert.equal(worker.requested.length, 1);
  assert.equal(worker.requested[0].signal.aborted, true);
  assert.ok(Date.now() - started < 2500, 'the fetch must stop at the bounded wait, not the 3000 ms limit');
});

test('the cache is served first after an origin failure until the retry delay passes', async () => {
  const { worker, setMode } = warmedWorker();
  await worker.install();
  setMode('down');
  assert.equal(await (await worker.send(new WorkerRequest(`${ORIGIN}/index.html`, { mode: 'navigate' })).answer).text(), 'cached /index.html');
  assert.equal(await (await worker.send(new WorkerRequest(`${ORIGIN}/src/app.js`)).answer).text(), 'cached /src/app.js');
  assert.equal(worker.requested.length, 1, 'the origin must not be asked again during the retry delay');
  worker.advance(29999);
  assert.equal(await (await worker.send(new WorkerRequest(`${ORIGIN}/src/boot.js`)).answer).text(), 'cached /src/boot.js');
  assert.equal(worker.requested.length, 1);
  worker.advance(1);
  setMode('fresh');
  assert.equal(await (await worker.send(new WorkerRequest(`${ORIGIN}/src/boot.js`)).answer).text(), 'fresh /src/boot.js');
  assert.equal(worker.requested.length, 2);
});

test('a cache miss waits on the origin and stores a successful answer', async () => {
  const { worker, setMode } = warmedWorker();
  setMode('fresh');
  const result = worker.send(new WorkerRequest(`${ORIGIN}/src/scoring.js`));
  assert.equal(await (await result.answer).text(), 'fresh /src/scoring.js');
  assert.equal((await worker.entries().get(`${ORIGIN}/src/scoring.js`).text()), 'fresh /src/scoring.js');
});

test('a cache miss with no network rejects for a file and falls back to the shell for a navigation', async () => {
  const { worker, setMode } = warmedWorker();
  await worker.install();
  worker.entries().delete(`${ORIGIN}/src/scoring.js`);
  setMode('offline');
  await assert.rejects(worker.send(new WorkerRequest(`${ORIGIN}/src/scoring.js`)).answer, /offline/);
  const navigation = worker.send(new WorkerRequest(`${ORIGIN}/practice/unknown-path`, { mode: 'navigate' }));
  assert.equal(await (await navigation.answer).text(), 'cached /index.html');
});

test('a response that is not a basic same origin answer is returned without touching the cache', async () => {
  const { worker, setMode } = warmedWorker();
  await worker.install();
  setMode('opaque');
  assert.equal(await (await worker.send(new WorkerRequest(`${ORIGIN}/src/app.js`)).answer).text(), 'opaque body');
  assert.equal((await worker.entries().get(`${ORIGIN}/src/app.js`).text()), 'cached /src/app.js');
});

test('the cache key ignores the version query so versioned assets share one cached copy', async () => {
  const { worker, setMode } = warmedWorker();
  await worker.install();
  setMode('offline');
  const first = await (await worker.send(new WorkerRequest(`${ORIGIN}/src/app.js?v=2026-12-20-14`)).answer).text();
  const second = await (await worker.send(new WorkerRequest(`${ORIGIN}/src/app.js?v=2027-01-01-1`)).answer).text();
  assert.equal(first, 'cached /src/app.js');
  assert.equal(second, 'cached /src/app.js');
});

test('requests that are not same origin GETs are left to the browser', async () => {
  const { worker } = warmedWorker();
  await worker.install();
  assert.equal(worker.send(new WorkerRequest(`${ORIGIN}/src/app.js`, { method: 'POST' })).responded, false);
  assert.equal(worker.send(new WorkerRequest('https://another-origin.test/src/app.js')).responded, false);
  assert.equal(worker.requested.length, 0);
});

test('a subdirectory install leaves sibling apps and lookalike paths alone', () => {
  const worker = startWorker();
  worker.sandbox.self.registration.scope = ORIGIN + '/redpen/';
  for (const path of ['/styles.css', '/redpen-other/index.html', '/another/app.js']) {
    assert.equal(worker.send(new WorkerRequest(ORIGIN + path)).responded, false);
  }
  assert.equal(worker.requested.length, 0);
});
