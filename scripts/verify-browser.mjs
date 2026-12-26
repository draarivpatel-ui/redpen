import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REDPEN_CASES } from '../src/cases.js';
import { ERROR_TYPES } from '../src/taxonomy.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// How long the failing origin holds every answer during the stalling check.
const ORIGIN_STALL_MS = 6000;
const CASE_COUNT = REDPEN_CASES.length;
const TYPE_COUNT = ERROR_TYPES.length;
const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.woff2', 'font/woff2']
]);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, timeoutMs, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function resolveStaticPath(root, requestPath) {
  const rootResolved = path.resolve(root);
  const cleanPath = requestPath === '/' ? '/index.html' : requestPath;
  let decoded;
  try {
    decoded = decodeURIComponent(cleanPath);
  } catch (_) {
    return null;
  }
  const resolved = path.resolve(rootResolved, `.${decoded}`);
  if (resolved !== rootResolved && !resolved.startsWith(`${rootResolved}${path.sep}`)) return null;
  return resolved;
}

// The static server can also act as a failing origin so the service worker fallback can be
// checked in a real browser. origin.mode is 'ok', 'unavailable' (every answer is a 503), or
// 'stall' (every answer waits origin.stallMs before it is sent).
async function startStaticServer(root) {
  const rootResolved = path.resolve(root);
  const origin = { mode: 'ok', stallMs: 0 };
  const pendingStalls = new Set();
  const serve = async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const filePath = resolveStaticPath(rootResolved, url.pathname);
      if (!filePath) {
        response.writeHead(403).end('forbidden');
        return;
      }
      const stat = await fs.lstat(filePath).catch(() => null);
      if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
        response.writeHead(404).end('not found');
        return;
      }
      const data = await fs.readFile(filePath);
      response.writeHead(200, {
        'content-type': MIME_TYPES.get(path.extname(filePath).toLowerCase()) || 'application/octet-stream',
        'cache-control': 'no-store'
      });
      response.end(data);
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  };
  const server = http.createServer((request, response) => {
    if (origin.mode === 'unavailable') {
      response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      response.end('origin unavailable');
      return;
    }
    if (origin.mode !== 'stall') {
      serve(request, response);
      return;
    }
    const timer = setTimeout(() => {
      pendingStalls.delete(timer);
      serve(request, response);
    }, origin.stallMs);
    pendingStalls.add(timer);
    response.once('close', () => {
      clearTimeout(timer);
      pendingStalls.delete(timer);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  return {
    server,
    origin,
    url: `http://127.0.0.1:${port}/`,
    // A second origin for the same files, so it gets its own service worker and cache.
    altUrl: `http://localhost:${port}/`,
    close: async () => {
      for (const timer of pendingStalls) clearTimeout(timer);
      pendingStalls.clear();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

async function launchChrome(width, height) {
  await fs.access(CHROME);
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'redpen-verify-chrome-'));
  const args = [
    '--headless=new',
    '--mute-audio',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    `--window-size=${width},${height}`,
    'about:blank'
  ];
  const child = spawn(CHROME, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.resume();
  let stderrText = '';
  const endpoint = await withTimeout(new Promise((resolve, reject) => {
    child.stderr.on('data', (chunk) => {
      stderrText += chunk.toString();
      const match = stderrText.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) resolve(match[1]);
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => reject(new Error(`Chrome exited before DevTools was ready, code ${code}, signal ${signal}`)));
  }), 10000, 'Chrome DevTools startup');
  return { child, profileDir, endpoint };
}

async function createTarget(browserEndpoint, pageUrl) {
  const parsed = new URL(browserEndpoint);
  const endpoint = `http://${parsed.host}/json/new?${encodeURIComponent(pageUrl)}`;
  let response = await fetch(endpoint, { method: 'PUT' });
  if (!response.ok) response = await fetch(endpoint);
  if (!response.ok) throw new Error(`Could not create Chrome target: HTTP ${response.status}`);
  return response.json();
}

class CdpConnection {
  constructor(webSocket) {
    this.webSocket = webSocket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.eventLog = [];
    webSocket.addEventListener('message', (event) => this.handleMessage(event));
    webSocket.addEventListener('close', () => {
      for (const pending of this.pending.values()) pending.reject(new Error('CDP websocket closed'));
      this.pending.clear();
    });
  }

  static connect(webSocketUrl, timeoutMs = 10000) {
    const webSocket = new WebSocket(webSocketUrl);
    return withTimeout(new Promise((resolve, reject) => {
      webSocket.addEventListener('open', () => resolve(new CdpConnection(webSocket)), { once: true });
      webSocket.addEventListener('error', () => reject(new Error('CDP websocket connection failed')), { once: true });
    }), timeoutMs, 'CDP websocket connection');
  }

  handleMessage(event) {
    const message = JSON.parse(event.data);
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
      else pending.resolve(message.result || {});
      return;
    }
    if (message.method) {
      this.eventLog.push(message);
      if (this.eventLog.length > 400) this.eventLog.shift();
      for (const listener of this.listeners.get(message.method) || []) listener(message.params || {}, message);
    }
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    this.webSocket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
    });
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(listener);
  }

  close() {
    this.webSocket.close();
  }
}

function browserErrorFromEvent(method, params) {
  if (method === 'Runtime.exceptionThrown') {
    const details = params.exceptionDetails || {};
    return details.text || details.exception?.description || 'uncaught exception';
  }
  if (method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(params.type)) {
    return (params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ') || `console.${params.type}`;
  }
  if (method === 'Log.entryAdded' && params.entry?.level === 'error') {
    return params.entry.text || 'browser log error';
  }
  return null;
}

async function evaluate(cdp, expression, awaitPromise = false) {
  const response = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise
  });
  if (response.exceptionDetails) {
    throw new Error(`page evaluation failed: ${response.exceptionDetails.text || response.exceptionDetails.exception?.description}`);
  }
  return response.result?.value;
}

async function waitFor(cdp, expression, label, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let lastValue = null;
  while (Date.now() < deadline) {
    lastValue = await evaluate(cdp, expression);
    if (lastValue) return lastValue;
    await delay(100);
  }
  throw new Error(`${label} did not become true. Last value was ${JSON.stringify(lastValue)}`);
}

async function stopChrome(child, profileDir) {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    const exited = await Promise.race([
      new Promise((resolve) => child.once('exit', () => resolve(true))),
      delay(1500).then(() => false)
    ]);
    if (!exited && child.exitCode === null) child.kill('SIGKILL');
  }
  if (profileDir) {
    await fs.rm(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}

function tableFitProbeSource() {
  return `(() => {
    const wrap = document.querySelector('.table-wrap');
    return wrap ? { clientWidth: wrap.clientWidth, scrollWidth: wrap.scrollWidth } : null;
  })()`;
}


function overflowProbeSource() {
  return `(() => {
    const width = document.documentElement.clientWidth;
    const bad = [];
    for (const element of document.querySelectorAll('body *')) {
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.right <= width + 1 && rect.left >= -1) continue;
      let clipped = false;
      for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const overflow = getComputedStyle(parent).overflowX;
        if (overflow === 'hidden' || overflow === 'auto' || overflow === 'scroll') {
          clipped = true;
          break;
        }
      }
      if (!clipped) {
        bad.push({
          tag: element.tagName.toLowerCase(),
          className: String(element.className).slice(0, 80),
          left: Math.round(rect.left),
          right: Math.round(rect.right)
        });
      }
    }
    return {
      innerWidth: window.innerWidth,
      clientWidth: width,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      overflowElements: bad.slice(0, 12)
    };
  })()`;
}


function accessibilityProbeSource() {
  return `(() => {
    const issues = [];
    for (const button of document.querySelectorAll('button')) {
      const name = (button.textContent || button.getAttribute('aria-label') || '').trim();
      if (!name) issues.push('button without an accessible name');
    }
    for (const image of document.querySelectorAll('img')) {
      if (!image.hasAttribute('alt')) issues.push('image without an alt attribute');
    }
    for (const input of document.querySelectorAll('input, textarea')) {
      if (input.type === 'hidden') continue;
      const labelled = input.id && document.querySelector('label[for="' + input.id + '"]');
      const wrapped = input.closest('label');
      const aria = input.getAttribute('aria-label') || input.getAttribute('aria-labelledby');
      if (!labelled && !wrapped && !aria) issues.push(input.tagName.toLowerCase() + ' ' + (input.id || input.name || input.type) + ' without a label');
    }
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    let last = 0;
    for (const heading of headings) {
      const level = Number(heading.tagName.slice(1));
      if (last && level > last + 1) issues.push('heading level jumps from h' + last + ' to h' + level);
      last = level;
    }
    if (!document.querySelector('main')) issues.push('missing main landmark');
    if (!document.querySelector('.skip-link')) issues.push('missing skip link');
    if (!document.querySelector('[aria-live]')) issues.push('missing live region');
    if (document.querySelectorAll('article[role="listitem"]').length) issues.push('article element with role listitem');
    if (document.querySelectorAll('div[aria-label]:not([role])').length) issues.push('aria-label on a div without a role');
    const themeToggle = document.querySelector('#theme-toggle');
    if (themeToggle && themeToggle.hasAttribute('aria-pressed')) issues.push('theme toggle reports aria-pressed beside a changing label');
    if (themeToggle && !/^Switch to (dark|light) theme$/.test(themeToggle.getAttribute('aria-label') || '')) issues.push('theme toggle name does not say which theme it switches to');
    return Array.from(new Set(issues)).slice(0, 20);
  })()`;
}

function contrastProbeSource() {
  return `(() => {
    const issues = [];
    const seen = new Set();
    function parseColor(value) {
      if (!value || value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
      if (!value.startsWith('rgb')) return null;
      const inside = value.slice(value.indexOf('(') + 1, value.lastIndexOf(')'));
      const parts = inside.split(',').map((part) => Number.parseFloat(part.trim()));
      if (parts.length < 3 || parts.slice(0, 3).some((part) => !Number.isFinite(part))) return null;
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1 };
    }
    function blendOver(foreground, background) {
      const alpha = foreground.a + background.a * (1 - foreground.a);
      if (!alpha) return { r: 255, g: 255, b: 255, a: 1 };
      return {
        r: (foreground.r * foreground.a + background.r * background.a * (1 - foreground.a)) / alpha,
        g: (foreground.g * foreground.a + background.g * background.a * (1 - foreground.a)) / alpha,
        b: (foreground.b * foreground.a + background.b * background.a * (1 - foreground.a)) / alpha,
        a: alpha
      };
    }
    function luminance(color) {
      const convert = (value) => {
        const channel = value / 255;
        return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * convert(color.r) + 0.7152 * convert(color.g) + 0.0722 * convert(color.b);
    }
    function contrastRatio(foreground, background) {
      const first = luminance(foreground);
      const second = luminance(background);
      const lighter = Math.max(first, second);
      const darker = Math.min(first, second);
      return (lighter + 0.05) / (darker + 0.05);
    }
    function effectiveBackground(element) {
      const layers = [];
      for (let current = element; current && current.nodeType === 1; current = current.parentElement) {
        const color = parseColor(getComputedStyle(current).backgroundColor);
        if (color && color.a > 0) layers.push(color);
      }
      let background = { r: 255, g: 255, b: 255, a: 1 };
      for (let index = layers.length - 1; index >= 0; index -= 1) background = blendOver(layers[index], background);
      return background;
    }
    function directText(element) {
      if (element.tagName === 'BUTTON') return (element.textContent || '').trim();
      return Array.from(element.childNodes).filter((node) => node.nodeType === 3).map((node) => node.textContent.trim()).join(' ');
    }
    for (const element of document.querySelectorAll('h1, h2, h3, p, span, small, button, label, legend, summary, th, td, strong, output, em')) {
      const text = directText(element);
      if (!text) continue;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width < 1 || rect.height < 1) continue;
      const foreground = parseColor(style.color);
      if (!foreground) continue;
      const background = effectiveBackground(element);
      const solidForeground = blendOver(foreground, background);
      const ratio = contrastRatio(solidForeground, background);
      const fontSize = Number.parseFloat(style.fontSize);
      const fontWeight = Number.parseInt(style.fontWeight, 10) || 400;
      const largeText = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const required = largeText ? 3 : 4.5;
      const key = element.tagName + '|' + element.className + '|' + text.slice(0, 50);
      if (ratio + 0.02 < required && !seen.has(key)) {
        seen.add(key);
        issues.push(element.tagName.toLowerCase() + ' "' + text.slice(0, 42) + '" contrast ' + ratio.toFixed(2) + ' below ' + required);
      }
      if (issues.length >= 12) break;
    }
    return issues;
  })()`;
}

function targetSizeProbeSource() {
  return `(() => {
    const issues = [];
    for (const element of document.querySelectorAll('button, input, textarea, summary, a[href]')) {
      if (element.type === 'hidden' || element.type === 'range') continue;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const activation = element.closest('label') || element;
      const rect = activation.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      if (rect.width < 24 || rect.height < 24) {
        const name = (element.textContent || element.getAttribute('aria-label') || element.id || element.type || element.tagName).trim().slice(0, 42);
        issues.push(element.tagName.toLowerCase() + ' "' + name + '" target ' + Math.round(rect.width) + 'x' + Math.round(rect.height));
      }
      if (issues.length >= 12) break;
    }
    return issues;
  })()`;
}

async function prepareTarget(chrome, url, viewport, errors, label) {
  const target = await createTarget(chrome.endpoint, 'about:blank');
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 10000);
  for (const method of ['Runtime.exceptionThrown', 'Runtime.consoleAPICalled', 'Log.entryAdded']) {
    cdp.on(method, (params) => {
      const error = browserErrorFromEvent(method, params);
      if (error) errors.push(`${label}: ${error}`);
    });
  }
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.deviceScaleFactor || 1,
    mobile: Boolean(viewport.mobile)
  });
  if (viewport.mobile) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
  });
  return cdp;
}

async function navigateAndWait(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await waitFor(cdp, 'document.readyState === "complete"', 'document complete', 12000);
  await evaluate(cdp, 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))', true);
}

async function installExportProbe(cdp) {
  await evaluate(cdp, `(() => {
    window.__redpenExportProbe = [];
    if (!window.__redpenOriginalCreateObjectURL) {
      window.__redpenOriginalCreateObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        window.__redpenExportProbe.push(blob);
        return window.__redpenOriginalCreateObjectURL(blob);
      };
    }
    return true;
  })()`);
}

async function verifyCoreFlow(cdp, label, options = {}) {
  const failures = [];
  const expect = (condition, message) => {
    if (!condition) failures.push(`${label}: ${message}`);
  };

  const overflowNow = async (stage) => {
    const overflow = await evaluate(cdp, overflowProbeSource());
    expect(overflow.scrollWidth <= overflow.clientWidth + 1, `${stage} horizontal page overflow ${overflow.scrollWidth} wider than ${overflow.clientWidth}`);
    expect(overflow.overflowElements.length === 0, `${stage} unclipped overflowing elements ${JSON.stringify(overflow.overflowElements)}`);
  };

  // The dashboard state that depends on the answer key of a case: two rate cards, the error type
  // table rows as "Type | Caught | Catch rate | Wrong type | False flags", and the radar summary.
  const keyDependentState = () => evaluate(cdp, `(() => ({
    recall: document.querySelector('#score-recall')?.textContent || '',
    falseAlarm: document.querySelector('#score-false-alarm')?.textContent || '',
    overall: document.querySelector('#score-overall')?.textContent || '',
    rows: Array.from(document.querySelectorAll('#type-table-body tr')).map((row) => Array.from(row.querySelectorAll('th, td')).map((cell) => cell.textContent).join(' | ')),
    radar: document.querySelector('#radar-summary')?.textContent || '',
    note: document.querySelector('#type-table-note')?.hidden ? '' : document.querySelector('#type-table-note')?.textContent || '',
    totals: document.querySelectorAll('#fault-distribution .distribution-total').length
  }))()`);

  const expectNoSeededTotal = (state, stage, waitingRow, waitingNote) => {
    expect(state.recall === 'Not measured', `${stage} recall is measured before a reveal: ${state.recall}`);
    expect(state.falseAlarm === 'Not measured', `${stage} false-alarm avoidance is measured before a reveal: ${state.falseAlarm}`);
    expect(state.overall === 'Not measured', `${stage} overall score is measured before a reveal: ${state.overall}`);
    expect(state.rows.length === TYPE_COUNT && state.rows.every((row) => !/\d+\/\d+/.test(row)), `${stage} error type table shows a seeded total before a reveal ${JSON.stringify(state.rows)}`);
    expect(state.rows.every((row) => !/\d(?:\d|\.)*%|blind spot/.test(row)), `${stage} error type table shows a catch rate before a reveal ${JSON.stringify(state.rows)}`);
    expect(!/percent/.test(state.radar), `${stage} radar summary reports a catch rate before a reveal: ${state.radar}`);
    expect(state.totals === 0, `${stage} fault total appeared in the case view before a reveal`);
    if (waitingRow) expect(state.rows.includes(waitingRow), `${stage} error type table is missing the waiting catch ${JSON.stringify(state.rows)}`);
    if (waitingNote) expect(state.note === waitingNote, `${stage} waiting note mismatch: ${state.note}`);
  };

  await waitFor(cdp, `document.querySelectorAll('#case-list .case-card').length === ${CASE_COUNT}`, `${label} case list render`);
  await waitFor(cdp, `document.querySelectorAll('#segments .segment-card').length >= 6`, `${label} segment render`);
  await installExportProbe(cdp);

  const initial = await evaluate(cdp, `(() => ({
    title: document.title,
    cases: document.querySelectorAll('#case-list .case-card').length,
    segments: document.querySelectorAll('#segments .segment-card').length,
    graderEmpty: document.querySelector('#grader-content .empty-state') !== null,
    sourceOpen: document.querySelector('.source-details')?.open,
    entryCues: document.querySelectorAll('.segment-entry-cue').length,
    verdict: document.querySelector('#grader-content')?.textContent || '',
    caseStatuses: Array.from(document.querySelectorAll('.case-card-status')).map((status) => status.textContent),
    stepAffordances: Array.from(document.querySelectorAll('.segment-select')).map((button) => {
      const style = getComputedStyle(button);
      return { border: style.borderTopColor, background: style.backgroundColor, padding: style.padding };
    }),
    viewportWidth: window.innerWidth,
    workspaceTop: document.querySelector('.workspace')?.getBoundingClientRect().top,
    sidebarTop: document.querySelector('.case-sidebar')?.getBoundingClientRect().top,
    radar: document.querySelector('#radar-chart .radar-value') !== null,
    theme: document.documentElement.dataset.theme,
    faultStrip: {
      text: document.querySelector('#fault-distribution')?.textContent || '',
      notice: document.querySelectorAll('#fault-distribution .distribution-hidden').length,
      totals: document.querySelectorAll('#fault-distribution .distribution-total').length,
      chips: document.querySelectorAll('#fault-distribution .distribution-chip').length
    },
    finishPromptHidden: document.querySelector('#finish-confirm')?.hidden
  }))()`);
  expect(initial.title === 'Redpen', `unexpected title ${initial.title}`);
  expect(initial.cases === CASE_COUNT, `expected ${CASE_COUNT} cases, got ${initial.cases}`);
  expect(initial.segments >= 6, `expected at least 6 segments, got ${initial.segments}`);
  expect(initial.graderEmpty, 'grader empty state did not render');
  expect(initial.sourceOpen === false, 'source packet is expanded on the initial worksheet');
  expect(initial.entryCues === 0, `initial worksheet has a biased entry cue on ${initial.entryCues} steps`);
  expect(initial.verdict.includes('Your verdict: Select a step you would challenge.'), `initial verdict prompt mismatch ${initial.verdict}`);
  expect(initial.caseStatuses.length === CASE_COUNT && initial.caseStatuses.every((status) => status === 'Not graded yet'), `initial case status copy mismatch ${JSON.stringify(initial.caseStatuses)}`);
  expect(initial.stepAffordances.length >= 6 && initial.stepAffordances.every((style) => JSON.stringify(style) === JSON.stringify(initial.stepAffordances[0])), `ungraded steps do not have equal affordances ${JSON.stringify(initial.stepAffordances)}`);
  if (initial.viewportWidth <= 768) expect(initial.workspaceTop < initial.sidebarTop, `mobile worksheet does not precede the case directory ${JSON.stringify(initial)}`);
  expect(initial.radar, 'radar value polygon did not render');
  expect(initial.faultStrip.totals === 0 && initial.faultStrip.chips === 0 && !/\d/.test(initial.faultStrip.text), `fault count or type mix is visible before reveal ${JSON.stringify(initial.faultStrip)}`);
  expect(initial.faultStrip.notice === 1, `hidden fault notice did not render ${JSON.stringify(initial.faultStrip)}`);
  expect(initial.finishPromptHidden !== false, 'finish confirmation is open before it was requested');

  await overflowNow('initial');
  const clippedLabels = await evaluate(cdp, `(() => {
    const card = document.querySelector('.radar-panel').getBoundingClientRect();
    return Array.from(document.querySelectorAll('.radar-label')).filter((label) => {
      const box = label.getBoundingClientRect();
      return box.left < card.left + 4 || box.right > card.right - 4;
    }).map((label) => label.textContent);
  })()`);
  expect(clippedLabels.length === 0, `radar labels run past their card ${JSON.stringify(clippedLabels)}`);
  const initialA11y = await evaluate(cdp, accessibilityProbeSource());
  expect(initialA11y.length === 0, `initial accessibility probe issues ${JSON.stringify(initialA11y)}`);
  const initialContrast = await evaluate(cdp, contrastProbeSource());
  expect(initialContrast.length === 0, `initial contrast probe issues ${JSON.stringify(initialContrast)}`);
  const initialTargets = await evaluate(cdp, targetSizeProbeSource());
  expect(initialTargets.length === 0, `initial target-size probe issues ${JSON.stringify(initialTargets)}`);
  const segmentName = await evaluate(cdp, `(() => {
    const button = document.querySelector('.segment-select');
    return button ? { override: button.getAttribute('aria-label'), text: button.textContent } : null;
  })()`);
  expect(segmentName && !segmentName.override && segmentName.text.includes('coefficients are'), `segment button accessible text missing or overridden ${JSON.stringify(segmentName)}`);
  const tableFit = await evaluate(cdp, tableFitProbeSource());
  expect(tableFit && tableFit.scrollWidth <= tableFit.clientWidth + 1, `error type table horizontal clipping ${JSON.stringify(tableFit)}`);

  await evaluate(cdp, `document.querySelector('[data-segment-id="quad-03"] .segment-select').click()`);
  await waitFor(cdp, `document.querySelector('#grader-content form.grader-form') !== null`, `${label} grader form`);
  const shortcutResult = await evaluate(cdp, `(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '¡', code: 'Digit1', altKey: true, bubbles: true, cancelable: true }));
    const first = document.querySelector('input[name="error-type"][value="sign-algebra"]');
    const afterPhysicalDigit = first.checked && document.activeElement === first;
    const correction = document.querySelector('#correction-input');
    correction.focus();
    correction.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', altKey: true, bubbles: true, cancelable: true }));
    const second = document.querySelector('input[name="error-type"][value="unit-mismatch"]');
    return {
      afterPhysicalDigit,
      editableSuppressed: first.checked && !second.checked && document.activeElement === correction
    };
  })()`);
  expect(shortcutResult.afterPhysicalDigit, `layout-independent Alt digit shortcut failed ${JSON.stringify(shortcutResult)}`);
  expect(shortcutResult.editableSuppressed, `Alt digit shortcut was not suppressed inside correction textarea ${JSON.stringify(shortcutResult)}`);
  await evaluate(cdp, `(() => {
    const input = document.querySelector('input[name="error-type"][value="sign-algebra"]');
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const correction = document.querySelector('#correction-input');
    correction.value = 'The factorization is (x - 2)(x - 3). Expanding those factors checks that the signs reproduce x² - 5x + 6 rather than x² + 5x + 6.';
    correction.dispatchEvent(new Event('input', { bubbles: true }));
    const confidence = document.querySelector('#confidence-input');
    confidence.value = '94';
    confidence.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await evaluate(cdp, `document.querySelector('#grader-content form.grader-form').requestSubmit()`);
  await waitFor(cdp, `document.querySelector('.feedback-card') !== null`, `${label} annotation feedback`);
  const feedback = await evaluate(cdp, `document.querySelector('.feedback-card')?.textContent || ''`);
  expect(/Correct faulty step/.test(feedback), `correct annotation did not produce correct feedback: ${feedback.slice(0, 160)}`);
  const storedCount = await evaluate(cdp, `(() => {
    try {
      const raw = localStorage.getItem('redpen.progress.v1');
      return raw ? JSON.parse(raw).annotations.length : 0;
    } catch (_) { return -1; }
  })()`);
  expect(storedCount === 1, `expected one stored annotation, got ${storedCount}`);
  const lockedAfterFeedback = await evaluate(cdp, `(() => ({
    locked: document.querySelector('#grader-content .locked-attempt') !== null,
    form: document.querySelector('#grader-content form.grader-form') !== null,
    text: document.querySelector('#grader-content')?.textContent || ''
  }))()`);
  expect(lockedAfterFeedback.locked && !lockedAfterFeedback.form, `submitted attempt did not lock after feedback ${JSON.stringify(lockedAfterFeedback)}`);
  expect(/Scored attempt locked/.test(lockedAfterFeedback.text), 'locked-attempt explanation did not render');

  const beforeReveal = await evaluate(cdp, `(() => {
    const card = (title) => Array.from(document.querySelectorAll('.case-card')).find((button) => button.textContent.includes(title));
    const quadratic = card('Quadratic answer audit');
    const untouched = card('Titration');
    return {
      status: quadratic ? quadratic.querySelector('.case-card-status')?.textContent || '' : '',
      result: document.querySelector('.case-result-card')?.textContent || '',
      totals: document.querySelectorAll('#fault-distribution .distribution-total').length,
      chips: document.querySelectorAll('#fault-distribution .distribution-chip').length,
      rubric: document.querySelector('.feedback-card .concept-checklist')?.textContent || '',
      untouchedStatus: untouched ? untouched.querySelector('.case-card-status')?.textContent || '' : '',
      finishPromptHidden: document.querySelector('#finish-confirm').hidden
    };
  })()`);
  expect(beforeReveal.status === '1 fault caught · score hidden until reveal', `case list shows the seeded total, a score, or a wrong catch count before reveal ${JSON.stringify(beforeReveal)}`);
  expect(/1 fault caught/.test(beforeReveal.result) && /Hidden until reveal/.test(beforeReveal.result) && !/\d+\/\d+ caught/.test(beforeReveal.result), `case results show the seeded total or a numeric score before reveal ${JSON.stringify(beforeReveal)}`);
  expect(beforeReveal.totals === 0 && beforeReveal.chips === 0, `fault count or type mix appeared before reveal ${JSON.stringify(beforeReveal)}`);
  expect(/Key Concept Checklist \(rubric terms matched\)2 of 2 rubric terms matched\. Not scored\./.test(beforeReveal.rubric) && /cannot judge whether an explanation is correct/.test(beforeReveal.rubric) && !/%/.test(beforeReveal.rubric), `key concept checklist missing or scored from feedback ${JSON.stringify(beforeReveal)}`);
  expect(beforeReveal.untouchedStatus === 'Not graded yet', `an untouched case shows evidence ${JSON.stringify(beforeReveal)}`);
  expect(beforeReveal.finishPromptHidden, 'finish confirmation opened without a request');

  // One correct mark must not report the seeded total or the type mix of the unfinished case.
  expectNoSeededTotal(
    await keyDependentState(),
    `${label} after one correct mark`,
    'Sign / algebra | 1 catch in an unfinished case | not measured | 0 | 0',
    'Not counted yet, in 1 unfinished case: 1 catch, 0 wrong-type marks, 0 false flags. They are added when each case is revealed.'
  );

  for (const id of ['export-json', 'export-csv', 'export-markdown']) {
    await evaluate(cdp, `document.querySelector('#${id}').click()`);
    await delay(120);
  }
  await waitFor(cdp, `window.__redpenExportProbe && window.__redpenExportProbe.length === 3`, `${label} export capture before a reveal`);
  const unfinishedExports = await evaluate(cdp, `(async () => {
    const texts = await Promise.all(window.__redpenExportProbe.map((blob) => blob.text()));
    const report = JSON.parse(texts[0]);
    const markdown = texts[2].split('\\n');
    return {
      summary: report.summary,
      seeded: report.blindSpots.map((spot) => spot.seeded),
      caseRecall: report.cases.map((row) => row.recall),
      caseOverall: report.cases.map((row) => row.overall),
      markdownRecall: markdown.includes('| Recall | not measured |'),
      markdownOverall: markdown.includes('| Error-Catch Calibration | not measured |'),
      markdownRow: markdown.includes('| Sign / algebra | 1 catch in an unfinished case | 0 | not measured | 0 | 0 |'),
      markdownRate: /33\\.3/.test(texts[2]),
      csvLines: texts[1].trimEnd().split('\\n')
    };
  })()`, true);
  const unfinishedSummary = unfinishedExports.summary;
  expect(unfinishedSummary.totalSeededFaults === 0 && unfinishedSummary.missedFaults === 0, `JSON export reports a seeded total before a reveal ${JSON.stringify(unfinishedSummary)}`);
  expect(unfinishedSummary.caughtFaults === 0 && unfinishedSummary.unfinishedCaught === 1, `JSON export does not list the waiting catch ${JSON.stringify(unfinishedSummary)}`);
  expect(unfinishedSummary.falsePositives === 0 && unfinishedSummary.unfinishedWrongType === 0 && unfinishedSummary.unfinishedFalseFlags === 0, `JSON export counts marks that were not made before a reveal ${JSON.stringify(unfinishedSummary)}`);
  expect(unfinishedSummary.recall === null && unfinishedSummary.falseAlarmRate === null, `JSON export reports a rate before a reveal ${JSON.stringify(unfinishedSummary)}`);
  expect(unfinishedExports.seeded.length === TYPE_COUNT && unfinishedExports.seeded.every((count) => count === 0), `JSON export reports a seeded count per type before a reveal ${JSON.stringify(unfinishedExports.seeded)}`);
  expect(unfinishedExports.caseRecall.length === 1 && unfinishedExports.caseRecall[0] === null, `JSON export reports case recall before a reveal ${JSON.stringify(unfinishedExports.caseRecall)}`);
  expect(unfinishedSummary.overall === null && unfinishedExports.caseOverall.length === 1 && unfinishedExports.caseOverall[0] === null, `JSON export reports an overall score before a reveal ${JSON.stringify({ summary: unfinishedSummary.overall, cases: unfinishedExports.caseOverall })}`);
  expect(unfinishedExports.markdownRecall && unfinishedExports.markdownOverall && unfinishedExports.markdownRow && !unfinishedExports.markdownRate, `Markdown export reports a seeded total or overall score before a reveal ${JSON.stringify({ recall: unfinishedExports.markdownRecall, overall: unfinishedExports.markdownOverall, row: unfinishedExports.markdownRow, rate: unfinishedExports.markdownRate })}`);
  expect(unfinishedExports.csvLines.length === 2 && /^annotation,algebra-quadratic-audit,/.test(unfinishedExports.csvLines[1]), `CSV export carries more than the marks made before a reveal ${JSON.stringify(unfinishedExports.csvLines)}`);

  const pageUrl = await evaluate(cdp, 'location.href');
  const feedbackBeforeReload = await evaluate(cdp, `document.querySelector('.feedback-card')?.textContent || ''`);
  await navigateAndWait(cdp, pageUrl);
  await waitFor(cdp, `document.querySelectorAll('#segments .segment-card').length >= 6`, `${label} render after reload`);
  await installExportProbe(cdp);
  const restoredFeedback = await evaluate(cdp, `(() => ({
    locked: document.querySelector('#grader-content .locked-attempt') !== null,
    form: document.querySelector('#grader-content form.grader-form') !== null,
    rubric: document.querySelector('.feedback-card .concept-checklist')?.textContent || '',
    repair: document.querySelector('.feedback-card .expert-repair p')?.textContent || '',
    text: document.querySelector('.feedback-card')?.textContent || ''
  }))()`);
  expect(restoredFeedback.locked && !restoredFeedback.form, `locked attempt was not restored after reload ${JSON.stringify(restoredFeedback)}`);
  expect(/2 of 2 rubric terms matched/.test(restoredFeedback.rubric), `key concept checklist did not survive the reload ${JSON.stringify(restoredFeedback)}`);
  expect(restoredFeedback.repair.length > 20, `reference repair did not survive the reload ${JSON.stringify(restoredFeedback)}`);
  expect(restoredFeedback.text === feedbackBeforeReload, `feedback changed across the reload ${JSON.stringify({ before: feedbackBeforeReload, after: restoredFeedback.text })}`);

  const keyResult = await evaluate(cdp, `(() => {
    const first = document.querySelector('[data-segment-id="quad-01"] .segment-select');
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    return document.activeElement?.dataset.segmentId || null;
  })()`);
  expect(keyResult === 'quad-02', `arrow key movement expected quad-02, got ${keyResult}`);

  // One false alarm used to reveal the clean step count, and with it the seeded total.
  await evaluate(cdp, `document.querySelector('[data-segment-id="quad-02"] .segment-select').click()`);
  await waitFor(cdp, `document.querySelector('#grader-content form.grader-form') !== null`, `${label} false alarm form`);
  await evaluate(cdp, `(() => {
    const input = document.querySelector('input[name="error-type"][value="boundary-error"]');
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const correction = document.querySelector('#correction-input');
    correction.value = 'This step should be checked against the original equation before it is trusted.';
    correction.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await evaluate(cdp, `document.querySelector('#grader-content form.grader-form').requestSubmit()`);
  await waitFor(cdp, `(document.querySelector('.feedback-card')?.textContent || '').includes('False alarm')`, `${label} false alarm feedback`);
  expectNoSeededTotal(
    await keyDependentState(),
    `${label} after one false alarm`,
    'Sign / algebra | 1 catch in an unfinished case | not measured | 0 | 0',
    'Not counted yet, in 1 unfinished case: 1 catch, 0 wrong-type marks, 1 false flag. They are added when each case is revealed.'
  );
  const afterFalseAlarm = await evaluate(cdp, `document.querySelector('.case-result-card')?.textContent || ''`);
  expect(/1 fault caught · 1 false alarm · 0 wrong type marks/.test(afterFalseAlarm), `case results do not show the false alarm made before a reveal: ${afterFalseAlarm}`);

  await evaluate(cdp, `document.querySelector('#finish-case').click()`);
  await waitFor(cdp, `document.querySelectorAll('.missed-detail').length >= 1`, `${label} missed fault reveal`);
  const scoreText = await evaluate(cdp, `document.querySelector('#score-overall')?.textContent || ''`);
  expect(/^\d+(?:\.\d+)?%$/.test(scoreText), `overall score did not render as a percent: ${scoreText}`);
  const revealed = await evaluate(cdp, `(() => {
    const quadratic = Array.from(document.querySelectorAll('.case-card')).find((button) => button.textContent.includes('Quadratic answer audit'));
    return {
      total: document.querySelector('#fault-distribution .distribution-total')?.textContent || '',
      chips: Array.from(document.querySelectorAll('#fault-distribution .distribution-chip')).map((chip) => chip.textContent),
      notice: document.querySelectorAll('#fault-distribution .distribution-hidden').length,
      status: quadratic ? quadratic.querySelector('.case-card-status')?.textContent || '' : '',
      result: document.querySelector('.case-result-card')?.textContent || '',
      promptHidden: document.querySelector('#finish-confirm').hidden
    };
  })()`);
  expect(revealed.total === '3 seeded faults', `revealed fault total expected 3 seeded faults, got ${JSON.stringify(revealed)}`);
  expect(revealed.chips.length >= 2 && revealed.chips.every((chip) => / \d$/.test(chip)), `revealed type mix did not render ${JSON.stringify(revealed.chips)}`);
  expect(revealed.notice === 0, `hidden fault notice is still shown after reveal ${JSON.stringify(revealed)}`);
  expect(/1\/3 faults caught/.test(revealed.status), `case list does not show the total after reveal ${JSON.stringify(revealed)}`);
  expect(/1\/3 faults caught/.test(revealed.result), `case results do not show the total after reveal ${JSON.stringify(revealed)}`);
  expect(revealed.promptHidden, 'a case with marks asked for confirmation before finishing');

  // The reveal is what makes the seeded totals and the rates reportable.
  const revealedRates = await keyDependentState();
  expect(revealedRates.recall === '33.3%', `recall after the reveal expected 33.3%, got ${revealedRates.recall}`);
  expect(revealedRates.falseAlarm === '75%', `false-alarm avoidance after the reveal expected 75%, got ${revealedRates.falseAlarm}`);
  expect(revealedRates.rows.includes('Sign / algebra | 1/2 | 50%, blind spot | 0 | 0'), `error type table after the reveal ${JSON.stringify(revealedRates.rows)}`);
  expect(revealedRates.rows.includes('Logical leap | 0/1 | 0%, blind spot | 0 | 0'), `error type table after the reveal ${JSON.stringify(revealedRates.rows)}`);
  expect(revealedRates.rows.includes('Boundary error | untested | not measured | 0 | 1'), `error type table after the reveal ${JSON.stringify(revealedRates.rows)}`);
  expect(revealedRates.note === '', `waiting note is still shown after every started case was revealed: ${revealedRates.note}`);

  const completionBefore = await evaluate(cdp, `(JSON.parse(localStorage.getItem('redpen.progress.v1')).completedCases || {})['algebra-quadratic-audit']`);
  await evaluate(cdp, `(() => {
    const finish = document.querySelector('#finish-case');
    finish.click();
    finish.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return true;
  })()`);
  await delay(150);
  const repeatFinish = await evaluate(cdp, `(() => ({
    completedAt: (JSON.parse(localStorage.getItem('redpen.progress.v1')).completedCases || {})['algebra-quadratic-audit'],
    promptHidden: document.querySelector('#finish-confirm').hidden,
    finishDisabled: document.querySelector('#finish-case').disabled,
    focus: document.activeElement?.id || ''
  }))()`);
  expect(repeatFinish.finishDisabled, 'Finish is still enabled on a revealed case');
  expect(repeatFinish.completedAt === completionBefore, `Finish on a revealed case restamped its completion time ${JSON.stringify({ before: completionBefore, after: repeatFinish.completedAt })}`);
  expect(repeatFinish.promptHidden, 'Finish on a revealed case opened the zero mark confirmation');
  expect(repeatFinish.focus === 'fault-distribution', `focus should move to the revealed answers, focused ${repeatFinish.focus}`);

  await evaluate(cdp, `document.querySelector('[data-segment-id="quad-04"] .segment-select').click()`);
  await waitFor(cdp, `document.querySelector('#grader-content .locked-attempt') !== null`, `${label} revealed-case lock`);
  const revealedLock = await evaluate(cdp, `(() => ({
    form: document.querySelector('#grader-content form.grader-form') !== null,
    text: document.querySelector('#grader-content')?.textContent || ''
  }))()`);
  expect(!revealedLock.form && /Case answers revealed/.test(revealedLock.text), `revealed case still accepted new marks ${JSON.stringify(revealedLock)}`);

  await evaluate(cdp, `Array.from(document.querySelectorAll('.case-card')).find((button) => button.textContent.includes('Titration')).click()`);
  await waitFor(cdp, `document.querySelector('#case-title').textContent.includes('Titration')`, `${label} zero-mark case selection`);
  const lockState = `(() => ({
    cards: document.querySelectorAll('.case-result-card').length,
    completed: Object.keys((JSON.parse(localStorage.getItem('redpen.progress.v1') || '{}').completedCases) || {}).length,
    missed: document.querySelectorAll('#segments .segment-missed').length,
    focus: document.activeElement?.id || '',
    promptHidden: document.querySelector('#finish-confirm').hidden
  }))()`;
  await evaluate(cdp, `document.querySelector('#finish-case').click()`);
  await waitFor(cdp, `document.querySelector('#finish-confirm').hidden === false`, `${label} zero-mark confirmation`);
  const prompted = await evaluate(cdp, lockState);
  expect(prompted.cards === 1 && prompted.completed === 1, `an unmarked case locked before it was confirmed ${JSON.stringify(prompted)}`);
  expect(prompted.missed === 0, `seeded faults were revealed before the unmarked case was confirmed ${JSON.stringify(prompted)}`);
  expect(prompted.focus === 'finish-confirm-cancel', `confirmation should focus Keep grading, focused ${prompted.focus}`);
  expect(/perfect answer when the case has no seeded fault, and it scores zero when the case has any/.test(await evaluate(cdp, `document.querySelector('#finish-confirm-text').textContent`)), 'confirmation does not state what finishing without marks means');
  const promptContrast = await evaluate(cdp, contrastProbeSource());
  expect(promptContrast.length === 0, `confirmation panel contrast probe issues ${JSON.stringify(promptContrast)}`);
  await evaluate(cdp, `document.querySelector('#finish-case').click()`);
  await delay(150);
  expect((await evaluate(cdp, lockState)).completed === 1, 'pressing Finish again locked an unmarked case without confirmation');
  await evaluate(cdp, `document.querySelector('#finish-confirm-cancel').click()`);
  await waitFor(cdp, `document.querySelector('#finish-confirm').hidden`, `${label} confirmation dismissed`);
  const dismissed = await evaluate(cdp, lockState);
  expect(dismissed.completed === 1 && dismissed.focus === 'finish-case', `Keep grading should leave the case open and refocus Finish ${JSON.stringify(dismissed)}`);
  await evaluate(cdp, `document.querySelector('#finish-case').click()`);
  await waitFor(cdp, `document.querySelector('#finish-confirm').hidden === false`, `${label} zero-mark confirmation reopened`);
  await evaluate(cdp, `document.querySelector('#finish-confirm').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await waitFor(cdp, `document.querySelector('#finish-confirm').hidden`, `${label} confirmation closed by Escape`);
  expect((await evaluate(cdp, lockState)).completed === 1, 'Escape confirmed an unmarked case instead of dismissing it');
  await evaluate(cdp, `document.querySelector('#finish-case').click()`);
  await waitFor(cdp, `document.querySelector('#finish-confirm').hidden === false`, `${label} zero-mark confirmation opened a third time`);
  await evaluate(cdp, `document.querySelector('#finish-confirm-accept').click()`);
  await waitFor(cdp, `document.querySelectorAll('.case-result-card').length === 2`, `${label} zero-mark case evidence`);
  const zeroCompletion = await evaluate(cdp, `(() => {
    const raw = localStorage.getItem('redpen.progress.v1');
    const progress = raw ? JSON.parse(raw) : {};
    return {
      completed: Object.keys(progress.completedCases || {}).sort(),
      cards: document.querySelectorAll('.case-result-card').length,
      recall: document.querySelector('#score-recall')?.textContent || ''
    };
  })()`);
  expect(zeroCompletion.completed.length === 2, `expected two completed grading passes ${JSON.stringify(zeroCompletion)}`);
  expect(zeroCompletion.cards === 2, `zero-mark completion missing from case results ${JSON.stringify(zeroCompletion)}`);
  expect(zeroCompletion.recall === '16.7%', `zero-mark completion should lower pooled recall to 16.7%, got ${zeroCompletion.recall}`);
  expect(await evaluate(cdp, `document.querySelector('#finish-case').disabled`), 'Finish is still enabled on a revealed case with no marks');

  for (const id of ['export-json', 'export-csv', 'export-markdown']) {
    await evaluate(cdp, `document.querySelector('#${id}').click()`);
    await delay(120);
  }
  await waitFor(cdp, `window.__redpenExportProbe && window.__redpenExportProbe.length === 3`, `${label} export capture`);
  const exportCheck = await evaluate(cdp, `(async () => {
    const blobs = window.__redpenExportProbe;
    const texts = await Promise.all(blobs.map((blob) => blob.text()));
    return {
      json: JSON.parse(texts[0]).schema,
      report: JSON.parse(texts[0]),
      csvHeader: texts[1].split('\\n')[0],
      csvCompletionRows: texts[1].split('\\n').filter((line) => line.startsWith('case-completion,')).length,
      markdownTitle: texts[2].split('\\n')[0]
    };
  })()`, true);
  expect(exportCheck.json === 'redpen-report/v2', `JSON export schema mismatch ${exportCheck.json}`);
  expect(exportCheck.report.summary.completedCases === 2 && exportCheck.report.cases.length === 2, `JSON export omitted completed evidence ${JSON.stringify(exportCheck.report.summary)}`);
  expect(exportCheck.report.summary.totalSeededFaults === 6 && exportCheck.report.summary.recall === 16.7, `JSON export does not report the totals of two revealed cases ${JSON.stringify(exportCheck.report.summary)}`);
  expect(/^record_type,case_id/.test(exportCheck.csvHeader), `CSV export header mismatch ${exportCheck.csvHeader}`);
  expect(exportCheck.csvCompletionRows === 2, `CSV export completion rows expected 2, got ${exportCheck.csvCompletionRows}`);
  expect(exportCheck.markdownTitle === '# Redpen local grading report', `Markdown export title mismatch ${exportCheck.markdownTitle}`);

  // A completely clean case. Nothing says so before the reveal, and an unmarked pass is perfect.
  const openCase = async (title) => {
    await evaluate(cdp, `Array.from(document.querySelectorAll('.case-card')).find((button) => button.textContent.includes('${title}')).click()`);
    await waitFor(cdp, `document.querySelector('#case-title').textContent.includes('${title}')`, `${label} ${title} selection`);
  };
  await openCase('Screening test');
  const cleanBefore = await evaluate(cdp, `document.querySelector('#fault-distribution').textContent`);
  expect(cleanBefore === initial.faultStrip.text, `the clean case shows a different notice before its reveal: ${cleanBefore}`);
  await evaluate(cdp, `document.querySelector('#finish-case').click()`);
  await waitFor(cdp, `document.querySelector('#finish-confirm').hidden === false`, `${label} clean case confirmation`);
  await evaluate(cdp, `document.querySelector('#finish-confirm-accept').click()`);
  await waitFor(cdp, `document.querySelectorAll('.case-result-card').length === 3`, `${label} clean case evidence`);
  const cleanAfter = await evaluate(cdp, `(() => ({
    total: document.querySelector('#fault-distribution .distribution-total')?.textContent || '',
    status: document.querySelector('.case-card[aria-current="true"] .case-card-status')?.textContent || '',
    clean: document.querySelectorAll('#segments .status-clean').length,
    missed: document.querySelectorAll('.missed-detail').length,
    recall: document.querySelector('#score-recall')?.textContent || ''
  }))()`);
  expect(cleanAfter.total === 'No seeded faults. Every step is correct.' && cleanAfter.missed === 0 && cleanAfter.clean === 7, `clean case reveal ${JSON.stringify(cleanAfter)}`);
  expect(cleanAfter.status === 'No seeded faults · score 100%', `clean case status ${JSON.stringify(cleanAfter)}`);
  expect(cleanAfter.recall === '16.7%', `a clean case must not change recall, got ${cleanAfter.recall}`);

  // Python indentation carries meaning, so the code must keep every leading space on screen.
  await openCase('Loop analysis');
  const code = await evaluate(cdp, `(() => {
    const block = document.querySelector('#case-code');
    const style = getComputedStyle(block);
    const text = block.querySelector('code').firstChild;
    const left = (offset) => { const range = document.createRange(); range.setStart(text, offset); range.setEnd(text, offset + 1); return range.getBoundingClientRect().left; };
    const starts = [];
    let offset = 0;
    for (const line of text.data.split('\\n')) { starts.push(Math.round(left(offset + line.length - line.trimStart().length))); offset += line.length + 1; }
    return { hidden: block.hidden, whiteSpace: style.whiteSpace, font: style.fontFamily, starts, fits: block.getBoundingClientRect().right <= document.documentElement.clientWidth };
  })()`);
  const indent = code.starts.map((value) => value - code.starts[0]);
  expect(!code.hidden && /^pre$|preserve nowrap/.test(code.whiteSpace) && /mono/i.test(code.font), `code block style ${JSON.stringify(code)}`);
  expect(indent.length === 6 && indent[1] > 10 && indent[2] === indent[1] && indent[3] > indent[2] && indent[4] > indent[3] && indent[5] === indent[1], `Python indentation collapsed ${JSON.stringify(indent)}`);
  expect(code.fits, 'the code block runs past the page');
  await overflowNow('code case');
  if (options.codeShotPath) {
    await evaluate(cdp, `document.querySelector('#case-title').scrollIntoView()`);
    await fs.writeFile(options.codeShotPath, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  }

  // Grading a step with a second defensible type earns full credit, and wrong words stay unscored.
  await openCase('Angle conversion');
  expect(await evaluate(cdp, `document.querySelector('#case-code').hidden`), 'the code block is still shown on a case without code');
  await evaluate(cdp, `document.querySelector('[data-segment-id="geom-04"] .segment-select').click()`);
  await waitFor(cdp, `document.querySelector('#grader-content form.grader-form') !== null`, `${label} secondary type form`);
  const sixth = await evaluate(cdp, `(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '6', code: 'Digit6', altKey: true, bubbles: true, cancelable: true }));
    return document.querySelector('input[name="error-type"]:checked')?.value || '';
  })()`);
  expect(sixth === 'conceptual-confusion', `Alt plus 6 should choose the sixth type, chose ${sixth}`);
  await evaluate(cdp, `(() => {
    const input = document.querySelector('input[name="error-type"][value="sign-algebra"]');
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#correction-input').value = 'The y coordinate is wrong here and one half proves that sine is the x coordinate.';
    document.querySelector('#grader-content form.grader-form').requestSubmit();
    return true;
  })()`);
  await waitFor(cdp, `document.querySelector('.feedback-card') !== null`, `${label} secondary type feedback`);
  const secondary = await evaluate(cdp, `document.querySelector('.feedback-card').textContent`);
  expect(/Sign \/ algebra is a defensible label for this step and earns full type credit\. The primary label is Conceptual confusion\./.test(secondary), `secondary type feedback ${secondary}`);
  expect(/2 of 2 rubric terms matched\. Not scored\./.test(secondary) && /Reference Repair/.test(secondary), `checklist or reference repair missing ${secondary}`);
  const feedbackContrast = await evaluate(cdp, contrastProbeSource());
  expect(feedbackContrast.length === 0, `feedback contrast probe issues ${JSON.stringify(feedbackContrast)}`);
  await overflowNow('feedback');

  await evaluate(cdp, `document.querySelector('#theme-toggle').click()`);
  const darkTheme = await evaluate(cdp, `document.documentElement.dataset.theme`);
  expect(darkTheme === 'dark', `theme toggle did not enter dark mode, got ${darkTheme}`);
  const darkToggle = await evaluate(cdp, `(() => ({ name: document.querySelector('#theme-toggle').getAttribute('aria-label'), pressed: document.querySelector('#theme-toggle').hasAttribute('aria-pressed') }))()`);
  expect(darkToggle.name === 'Switch to light theme' && !darkToggle.pressed, `dark theme toggle misreports its action ${JSON.stringify(darkToggle)}`);
  const darkContrast = await evaluate(cdp, contrastProbeSource());
  expect(darkContrast.length === 0, `dark contrast probe issues ${JSON.stringify(darkContrast)}`);
  await evaluate(cdp, `document.querySelector('#theme-toggle').click()`);
  const lightTheme = await evaluate(cdp, `document.documentElement.dataset.theme`);
  expect(lightTheme === 'light', `theme toggle did not return to light mode, got ${lightTheme}`);
  expect((await evaluate(cdp, `document.querySelector('#theme-toggle').getAttribute('aria-label')`)) === 'Switch to dark theme', 'light theme toggle name does not name the dark theme');

  if (options.demo !== false) {
    await evaluate(cdp, `document.querySelector('#demo-button').click()`);
    await waitFor(cdp, `document.querySelector('#catch-first-error') && !document.querySelector('#catch-first-error').disabled`, `${label} Show me first-error action`, 5000);
    const firstCatch = await evaluate(cdp, `(() => {
      document.querySelector('#catch-first-error').click();
      const card = document.querySelector('[data-segment-id="proj-03"]');
      return {
        strike: card ? card.classList.contains('segment-instant-strike') : false,
        selected: card ? card.classList.contains('selected') : false,
        feedback: document.querySelector('#feedback-panel')?.textContent || '',
        precision: document.querySelector('#score-precision')?.textContent || '',
        note: document.querySelector('#demo-note')?.textContent || ''
      };
    })()`);
    expect(firstCatch.strike && firstCatch.selected, `Show me first catch did not strike and select the bogus step ${JSON.stringify(firstCatch)}`);
    expect(firstCatch.feedback.includes('Correct faulty step') && firstCatch.feedback.includes('Key Concept Checklist'), `Show me first catch did not open the plain-English check ${JSON.stringify(firstCatch)}`);
    expect(firstCatch.precision === '100%' && firstCatch.note.includes('First error caught'), `Show me first catch did not tick the score ${JSON.stringify(firstCatch)}`);
    await waitFor(cdp, `(document.querySelector('#demo-note')?.textContent || '').includes('Show me tour complete')`, `${label} Show me tour completion`, 12000);
    const demoMetrics = await evaluate(cdp, `(() => ({
      precision: document.querySelector('#score-precision')?.textContent,
      recall: document.querySelector('#score-recall')?.textContent,
      avoidance: document.querySelector('#score-false-alarm')?.textContent,
      mode: document.querySelector('#evidence-mode')?.textContent || ''
    }))()`);
    expect(demoMetrics.precision === '75%', `Show me tour precision expected 75%, got ${demoMetrics.precision}`);
    expect(demoMetrics.recall === '100%', `Show me tour recall expected 100%, got ${demoMetrics.recall}`);
    expect(demoMetrics.avoidance === '75%', `Show me tour false-alarm avoidance expected 75%, got ${demoMetrics.avoidance}`);
    expect(/Show me tour evidence/.test(demoMetrics.mode), 'Show me evidence mode label did not render');
    await evaluate(cdp, `Array.from(document.querySelectorAll('.case-card')).find((button) => button.textContent.includes('Quadratic answer audit')).click()`);
    await waitFor(cdp, `document.querySelector('#case-title').textContent.includes('Quadratic answer audit')`, 'demo cross-case selection');
    const crossCaseReveal = await evaluate(cdp, `document.querySelectorAll('.missed-detail').length`);
    expect(crossCaseReveal === 0, 'Show me tour completion must not reveal an unrelated case');
    await evaluate(cdp, `document.querySelector('#export-json').click()`);
    await waitFor(cdp, `window.__redpenExportProbe && window.__redpenExportProbe.length === 4`, `${label} demo export capture`);
    const demoExportCount = await evaluate(cdp, `(async () => {
      const blob = window.__redpenExportProbe[3];
      const report = JSON.parse(await blob.text());
      return { annotations: report.annotations.length, completedCases: report.summary.completedCases };
    })()`, true);
    expect(demoExportCount.annotations === 4, `demo export expected 4 demo annotations, got ${JSON.stringify(demoExportCount)}`);
    expect(demoExportCount.completedCases === 1, `demo export expected one isolated demo completion, got ${JSON.stringify(demoExportCount)}`);
    await evaluate(cdp, `document.querySelector('#return-student').click()`);
    await waitFor(cdp, `document.querySelector('#evidence-mode').textContent.includes('Student evidence')`, 'return to student evidence');
    await evaluate(cdp, `Array.from(document.querySelectorAll('.case-card')).find((button) => button.textContent.includes('Horizontal launch')).click()`);
    await waitFor(cdp, `document.querySelector('#case-title').textContent.includes('Horizontal launch')`, 'student physics case selection');
    const leakedDemoReveal = await evaluate(cdp, `document.querySelectorAll('.missed-detail').length`);
    expect(leakedDemoReveal === 0, 'Show me tour reveal must not leak into student evidence');
    await waitFor(cdp, `(document.querySelector('#evidence-mode')?.textContent || '').includes('Student evidence')`, `${label} return to student evidence`);
  }

  const finalA11y = await evaluate(cdp, accessibilityProbeSource());
  expect(finalA11y.length === 0, `final accessibility probe issues ${JSON.stringify(finalA11y)}`);
  const finalContrast = await evaluate(cdp, contrastProbeSource());
  expect(finalContrast.length === 0, `final contrast probe issues ${JSON.stringify(finalContrast)}`);
  const finalTargets = await evaluate(cdp, targetSizeProbeSource());
  expect(finalTargets.length === 0, `final target-size probe issues ${JSON.stringify(finalTargets)}`);
  await overflowNow('final');

  return failures;
}


async function verifyOfflineReplay(cdp, url, label) {
  const failures = [];
  try {
    await evaluate(cdp, `navigator.serviceWorker ? navigator.serviceWorker.ready.then(() => true) : false`, true);
    const controlled = await evaluate(cdp, `Boolean(navigator.serviceWorker && navigator.serviceWorker.controller)`);
    if (!controlled) {
      await navigateAndWait(cdp, url);
      await evaluate(cdp, `navigator.serviceWorker ? navigator.serviceWorker.ready.then(() => true) : false`, true);
    }
    const controllerNow = await evaluate(cdp, `Boolean(navigator.serviceWorker && navigator.serviceWorker.controller)`);
    if (!controllerNow) {
      failures.push(`${label}: service worker did not control the page before offline replay`);
      return failures;
    }
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1
    });
    await navigateAndWait(cdp, url);
    const offlineState = await evaluate(cdp, `(() => ({
      cases: document.querySelectorAll('#case-list .case-card').length,
      segments: document.querySelectorAll('#segments .segment-card').length,
      title: document.querySelector('#case-title')?.textContent || '',
      swText: document.querySelector('#sw-state')?.textContent || ''
    }))()`);
    if (offlineState.cases !== CASE_COUNT) failures.push(`${label}: offline replay rendered ${offlineState.cases} cases instead of ${CASE_COUNT}`);
    if (offlineState.segments < 6) failures.push(`${label}: offline replay rendered ${offlineState.segments} segments`);
    if (!offlineState.title) failures.push(`${label}: offline replay did not render a case title`);
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1
    });
    await navigateAndWait(cdp, url);
  } catch (error) {
    failures.push(`${label}: offline replay failed: ${error instanceof Error ? error.message : String(error)}`);
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1
    }).catch(() => {});
  }
  return failures;
}


// A failing origin must not break a page that is already cached. The stalling check runs on the
// main origin and the 503 check on a second origin, so each starts with a fresh worker that
// still waits on the network before it serves the cache.
async function verifyDegradedOrigin(cdp, server, url, label) {
  const failures = [];
  const measurements = {};
  const renderedCases = () => evaluate(cdp, `document.querySelectorAll('#case-list .case-card').length`);
  const ensureControlled = async (pageUrl) => {
    await evaluate(cdp, `navigator.serviceWorker ? navigator.serviceWorker.ready.then(() => true) : false`, true);
    const controlled = () => evaluate(cdp, `Boolean(navigator.serviceWorker && navigator.serviceWorker.controller)`);
    if (!(await controlled())) {
      await navigateAndWait(cdp, pageUrl);
      await evaluate(cdp, `navigator.serviceWorker ? navigator.serviceWorker.ready.then(() => true) : false`, true);
    }
    return controlled();
  };
  try {
    await cdp.send('Network.enable');
    if (!(await ensureControlled(url))) {
      failures.push(`${label}: service worker did not control the page before the stalling origin check`);
    } else {
      server.origin.mode = 'stall';
      server.origin.stallMs = ORIGIN_STALL_MS;
      const started = Date.now();
      await navigateAndWait(cdp, url);
      measurements.stalledOriginLoadMs = Date.now() - started;
      measurements.originStallMs = ORIGIN_STALL_MS;
      const stalledCases = await renderedCases();
      if (stalledCases !== CASE_COUNT) failures.push(`${label}: a stalling origin rendered ${stalledCases} cases instead of the cached ${CASE_COUNT}`);
      if (measurements.stalledOriginLoadMs >= ORIGIN_STALL_MS * 2) {
        failures.push(`${label}: a stalling origin took ${measurements.stalledOriginLoadMs} ms to load the cached app`);
      }
    }

    server.origin.mode = 'ok';
    server.origin.stallMs = 0;
    const altUrl = new URL('index.html', server.altUrl).toString();
    await navigateAndWait(cdp, altUrl);
    if (!(await ensureControlled(altUrl))) {
      failures.push(`${label}: service worker did not control the page before the unavailable origin check`);
    } else {
      server.origin.mode = 'unavailable';
      await navigateAndWait(cdp, altUrl);
      const unavailableCases = await renderedCases();
      const bodyText = await evaluate(cdp, `document.body ? document.body.textContent : ''`);
      if (unavailableCases !== CASE_COUNT) failures.push(`${label}: a 503 origin rendered ${unavailableCases} cases instead of the cached ${CASE_COUNT}`);
      if (/origin unavailable/.test(bodyText)) failures.push(`${label}: the origin error page replaced the cached app`);
    }
  } catch (error) {
    failures.push(`${label}: degraded origin check failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    server.origin.mode = 'ok';
    server.origin.stallMs = 0;
    await navigateAndWait(cdp, url).catch(() => {});
  }
  return { failures, measurements };
}


async function verifyLayoutOnly(cdp, label, options = {}) {
  const failures = [];
  await waitFor(cdp, `document.querySelectorAll('#case-list .case-card').length === ${CASE_COUNT}`, `${label} case list render`);
  await waitFor(cdp, `document.querySelectorAll('#segments .segment-card').length >= 6`, `${label} segment render`);
  const overflow = await evaluate(cdp, overflowProbeSource());
  if (overflow.scrollWidth > overflow.clientWidth + 1) failures.push(`${label}: horizontal page overflow ${overflow.scrollWidth} wider than ${overflow.clientWidth}`);
  if (overflow.overflowElements.length) failures.push(`${label}: unclipped overflowing elements ${JSON.stringify(overflow.overflowElements)}`);
  const tableFit = await evaluate(cdp, tableFitProbeSource());
  if (!tableFit || tableFit.scrollWidth > tableFit.clientWidth + 1) failures.push(`${label}: error type table horizontal clipping ${JSON.stringify(tableFit)}`);
  const a11y = await evaluate(cdp, accessibilityProbeSource());
  if (a11y.length) failures.push(`${label}: accessibility probe issues ${JSON.stringify(a11y)}`);
  const audit = await evaluate(cdp, `(() => ({
    sourceOpen: document.querySelector('.source-details')?.open,
    entryCues: document.querySelectorAll('.segment-entry-cue').length,
    verdict: document.querySelector('#grader-content')?.textContent || '',
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    workspaceTop: document.querySelector('.workspace')?.getBoundingClientRect().top,
    sidebarTop: document.querySelector('.case-sidebar')?.getBoundingClientRect().top,
    steps: Array.from(document.querySelectorAll('#segments .segment-card')).slice(0, 3).map((card) => {
      const rect = card.getBoundingClientRect();
      return { id: card.dataset.segmentId, top: Math.round(rect.top), bottom: Math.round(rect.bottom) };
    })
  }))()`);
  if (audit.sourceOpen !== false) failures.push(`${label}: source packet is expanded`);
  if (audit.entryCues !== 0) failures.push(`${label}: biased entry cue appears on ${audit.entryCues} steps`);
  if (!audit.verdict.includes('Your verdict: Select a step you would challenge.')) failures.push(`${label}: initial verdict prompt mismatch ${audit.verdict}`);
  if (audit.viewportWidth <= 768 && !(audit.workspaceTop < audit.sidebarTop)) failures.push(`${label}: worksheet does not precede the case directory ${JSON.stringify(audit)}`);
  if (options.firstFold) {
    const ids = audit.steps.map((step) => step.id);
    const expected = ['quad-01', 'quad-02', 'quad-03'];
    if (JSON.stringify(ids) !== JSON.stringify(expected)) failures.push(`${label}: landing steps changed ${JSON.stringify(ids)}`);
    if (audit.steps.length !== 3 || audit.steps.some((step) => step.top < 0 || step.bottom > audit.viewportHeight + 1)) {
      failures.push(`${label}: Steps 1 to 3 are not all above the ${audit.viewportHeight}px fold ${JSON.stringify(audit.steps)}`);
    }
  }
  return failures;
}

async function verifyViewport({ chrome, url, label, viewport, screenshotPath, demo, server, measurements }) {
  const errors = [];
  const cdp = await prepareTarget(chrome, url, viewport, errors, label);
  try {
    await navigateAndWait(cdp, url);
    const hadStoredProgress = await evaluate(cdp, `(() => {
      try { return localStorage.getItem('redpen.progress.v1') !== null; } catch (_) { return false; }
    })()`);
    if (hadStoredProgress) {
      await evaluate(cdp, `localStorage.removeItem('redpen.progress.v1')`);
      await navigateAndWait(cdp, url);
    }
    if (screenshotPath) {
      await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
      const initialShot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      await fs.writeFile(screenshotPath.replace(/\.png$/, '-initial.png'), Buffer.from(initialShot.data, 'base64'));
    }
    const failures = await verifyCoreFlow(cdp, label, { demo, codeShotPath: screenshotPath && screenshotPath.replace(/\.png$/, '-code.png') });
    errors.push(...failures);
    if (url.startsWith('http') && demo) {
      errors.push(...await verifyOfflineReplay(cdp, url, label));
    }
    if (screenshotPath) {
      await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
      const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      await fs.writeFile(screenshotPath, Buffer.from(screenshot.data, 'base64'));
    }
    if (server && measurements) {
      const degraded = await verifyDegradedOrigin(cdp, server, url, label);
      errors.push(...degraded.failures);
      Object.assign(measurements, degraded.measurements);
    }
  } catch (error) {
    errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    cdp.close();
  }
  return errors;
}

async function main() {
  const screenshotDir = path.join(ROOT, 'verification');
  const server = await startStaticServer(ROOT);
  const chrome = await launchChrome(1440, 1000);
  const allErrors = [];
  const measurements = {};
  try {
    const httpUrl = new URL('index.html', server.url).toString();
    allErrors.push(...await verifyViewport({
      chrome,
      url: httpUrl,
      label: 'desktop-http',
      viewport: { width: 1440, height: 1000 },
      screenshotPath: path.join(screenshotDir, 'desktop-http.png'),
      demo: true,
      server,
      measurements
    }));
    for (const layoutCheck of [
      { label: 'audit-desktop-http', viewport: { width: 1280, height: 800 }, firstFold: true, fresh: true },
      { label: 'laptop-http', viewport: { width: 1366, height: 768 } },
      { label: 'tablet-http', viewport: { width: 1024, height: 900 } },
      { label: 'small-tablet-http', viewport: { width: 768, height: 900 } }
    ]) {
      const errors = [];
      const cdp = await prepareTarget(chrome, httpUrl, layoutCheck.viewport, errors, layoutCheck.label);
      try {
        await navigateAndWait(cdp, httpUrl);
        if (layoutCheck.fresh) {
          await evaluate(cdp, `localStorage.removeItem('redpen.progress.v1')`);
          await navigateAndWait(cdp, httpUrl);
        }
        errors.push(...await verifyLayoutOnly(cdp, layoutCheck.label, { firstFold: Boolean(layoutCheck.firstFold) }));
      } catch (error) {
        errors.push(`${layoutCheck.label}: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        cdp.close();
      }
      allErrors.push(...errors);
    }
    allErrors.push(...await verifyViewport({
      chrome,
      url: httpUrl,
      label: 'mobile-http',
      viewport: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
      screenshotPath: path.join(screenshotDir, 'mobile-http.png'),
      demo: false
    }));
    const fileUrl = new URL(`file://${path.join(ROOT, 'index.html')}`).toString();
    allErrors.push(...await verifyViewport({
      chrome,
      url: fileUrl,
      label: 'desktop-file',
      viewport: { width: 1440, height: 1000 },
      screenshotPath: path.join(screenshotDir, 'desktop-file.png'),
      demo: false
    }));
  } finally {
    await stopChrome(chrome.child, chrome.profileDir);
    await server.close();
  }

  const report = {
    ok: allErrors.length === 0,
    errors: allErrors,
    checked: ['desktop-http', 'audit-desktop-http', 'laptop-http', 'tablet-http', 'small-tablet-http', 'mobile-http', 'desktop-file'],
    screenshots: ['verification/desktop-http.png', 'verification/mobile-http.png', 'verification/desktop-file.png'],
    measurements
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
