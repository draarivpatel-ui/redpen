import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REDPEN_CASES } from '../src/cases.js';
import { ERROR_TYPES } from '../src/taxonomy.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// How long the failing origin holds every answer during the stalling check.
const ORIGIN_STALL_MS = 6000;
const CASE_COUNT = REDPEN_CASES.length;
const steps = REDPEN_CASES.flatMap((item) => item.segments);
const inventory = { cases: CASE_COUNT, segments: steps.length, faults: steps.filter((step) => step.fault).length };
let assertions = 0;
const captures = new Map();
const contrast = { light: {}, dark: {} };
// Layout measurements that document where the mobile case switcher lands on a phone.
const layoutProbes = {};

function check(failures, condition, message) {
  assertions += 1;
  if (!condition) failures.push(message);
}

async function capture(cdp, file) {
  await evaluate(cdp, 'document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))', true);
  // Allow sticky panels to settle after the programmatic scroll and focus changes.
  await delay(180);
  const png = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })).data, 'base64');
  const name = path.basename(file);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width > 1600 || png.length < 20000 || captures.has(name)) throw new Error('Invalid screenshot ' + name);
  captures.set(name, { width, height });
  await fs.writeFile(file, png);
}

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

// Count pages in a Chrome Page.printToPDF result. Prefer the /Count field from the page tree
// root (/Type /Pages ... /Count N). Fall back to counting /Type /Page objects, using (?!\w)
// so /Pages, /PageLabel and similar names are not miscounted.
function countPdfPages(bytes) {
  const text = bytes.toString('latin1');
  const treeMatch = text.match(/\/Type\s*\/Pages[^>]*?\/Count\s+(\d+)/);
  if (treeMatch) return Number.parseInt(treeMatch[1], 10);
  const pageObjects = text.match(/\/Type\s*\/Page(?!\w)/g);
  return pageObjects ? pageObjects.length : 0;
}

// Extract visible text from a Chrome Page.printToPDF result using pdftotext (poppler-utils).
// Chrome subsets fonts with custom encodings, so regex-based extraction from raw content
// streams is unreliable. pdftotext handles the font CMaps correctly. The PDF is written to a
// temporary file, converted, and the temp file is removed. The result is lowercased and
// whitespace-normalized for substring assertions.
async function extractPdfText(bytes) {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const os = await import('node:os');
  const execFileAsync = promisify(execFile);
  const tmp = path.join(os.tmpdir(), `redpen-pdf-text-${process.pid}-${Date.now()}.pdf`);
  try {
    await fs.writeFile(tmp, bytes);
    const { stdout } = await execFileAsync('/opt/homebrew/bin/pdftotext', ['-layout', tmp, '-'], { maxBuffer: 16 * 1024 * 1024 });
    return stdout.replace(/\s+/g, ' ').toLowerCase();
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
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
  const top = path.relative(rootResolved, resolved).split(path.sep)[0];
  if (!['index.html', 'styles.css', 'sw.js', 'manifest.webmanifest', 'assets', 'src'].includes(top)) return null;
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
  await fs.mkdir(path.join(ROOT, 'verification'), { recursive: true });
  const profileDir = await fs.mkdtemp(path.join(ROOT, 'verification', 'redpen-verify-chrome-'));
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
  }), 10000, 'Chrome DevTools startup').catch(async error => {
    await stopChrome(child, profileDir);
    throw error;
  });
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

function contrastProbeSource(probeFocus, root = 'body') {
  return `(() => {
    const issues = [];
    const minima = { text: Infinity, border: Infinity, focus: Infinity };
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
    function measure(kind, element, color, background) {
      const foreground = parseColor(color);
      const ratio = foreground && contrastRatio(blendOver(foreground, background), background);
      minima[kind] = Math.min(minima[kind], ratio);
      if (!(ratio >= (kind === 'text' ? 4.5 : 3)) && issues.length < 10) {
        issues.push([kind, element.id || element.className || element.tagName, ratio]);
      }
    }
    const previous = document.activeElement;
    for (const element of document.querySelectorAll('${root} *:not(.visually-hidden)')) {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (style.visibility === 'hidden' || rect.width < 1 || rect.height < 1) continue;
      const background = effectiveBackground(element);
      if (Array.from(element.childNodes).some(node => node.nodeType === 3 && node.textContent.trim()) || element.matches('textarea, select, input[type="text"], input[type="file"]')) {
        measure('text', element, element.matches('svg text') ? style.fill : style.color, background);
      }
      if (element.matches('textarea')) measure('text', element, getComputedStyle(element, '::placeholder').color, background);
      const before = getComputedStyle(element, '::before');
      if (element.matches('td') && before.content !== 'none') measure('text', element, before.color, background);
      if (element.matches('.segment-label:not(.inked)')) measure('border', element, before.borderTopColor, background);
      if (element.matches('.rate-bar > span')) measure('border', element, style.backgroundColor, effectiveBackground(element.parentElement));
      if (element.matches('.button, .case-card, .type-choice, input, textarea, select, .export-group, .class-badge, .rate-bar')) {
        const outside = effectiveBackground(element.parentElement);
        for (const side of ['Top', 'Bottom', 'Left', 'Right']) {
          if (parseFloat(style['border' + side + 'Width'])) measure('border', element, style['border' + side + 'Color'], outside);
        }
      }
      if (${probeFocus} && element.matches('button:enabled, a[href], input, textarea, summary, [tabindex="0"]')) {
        element.focus({ preventScroll: true });
        if (!element.matches(':focus-visible')) issues.push(['keyboard focus missing', element.id || element.className]);
      }
      if (element.matches(':focus-visible')) {
        const ring = element.matches('.segment-select') ? getComputedStyle(element, '::after') : style;
        if (parseFloat(ring.outlineWidth) < 3) issues.push(['missing focus ring', element.id || element.className]);
        measure('focus', element, ring.outlineColor, ring.outlineOffset.startsWith('-') ? background : effectiveBackground(element.parentElement));
      }
    }
    if (${probeFocus}) previous.focus({ preventScroll: true });
    return { issues, minima };
  })()`;
}

async function checkContrast(cdp, expect, stage, root = 'body') {
  const probeFocus = root !== 'body' || ['initial', 'form', 'prompt', 'tour'].includes(stage);
  if (probeFocus) {
    // Navigation resets Chrome's keyboard modality. Enter it again before traversing controls.
    await evaluate(cdp, 'window.__focusBeforeTab = document.activeElement; true');
    for (const type of ['keyDown', 'keyUp']) {
      await cdp.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    }
    await evaluate(cdp, 'window.__focusBeforeTab.focus({ preventScroll: true }); delete window.__focusBeforeTab');
  }
  // Save the full theme button state so the direct dataset.theme manipulation below
  // leaves no stale aria-label or textContent behind when the original theme is restored.
  const original = await evaluate(cdp, `(() => {
    const toggle = document.querySelector('#theme-toggle');
    return {
      theme: document.documentElement.dataset.theme,
      label: toggle ? toggle.getAttribute('aria-label') : null,
      text: toggle ? toggle.textContent : null
    };
  })()`);
  for (const theme of Object.keys(contrast)) {
    await evaluate(cdp, `document.documentElement.dataset.theme = '${theme}'`);
    const { issues, minima } = await evaluate(cdp, contrastProbeSource(probeFocus, root));
    expect(!issues.length, `${stage} ${theme} contrast: ${JSON.stringify(issues)}`);
    for (const [kind, value] of Object.entries(minima)) {
      if (value !== null) contrast[theme][kind] = Math.min(contrast[theme][kind] ?? Infinity, value);
    }
  }
  await evaluate(cdp, `(() => {
    const saved = ${JSON.stringify(original)};
    document.documentElement.dataset.theme = saved.theme;
    const toggle = document.querySelector('#theme-toggle');
    if (toggle && saved.label !== null) toggle.setAttribute('aria-label', saved.label);
    if (toggle && saved.text !== null) toggle.textContent = saved.text;
    return true;
  })()`);
}

async function verifyWorksheets(cdp, expect) {
  const results = await evaluate(cdp, `(() => {
    const rows = [];
    for (let i = 0; i < ${CASE_COUNT}; i++) {
      document.querySelectorAll('.case-card')[i].click();
      const notice = document.querySelector('#fault-distribution');
      const controls = [...document.querySelectorAll('.segment-select')];
      const styles = controls.map(button => {
        const card = button.closest('.segment-card');
        const chip = card.querySelector('.status-chip');
        const text = card.querySelector('.segment-text');
        return [card.className, button.className, button.getAttribute('aria-pressed'), chip.textContent,
          ...[card, chip, button, text, card.querySelector('.segment-label')].map(node => {
            const style = getComputedStyle(node);
            return [style.color, style.backgroundImage, style.backgroundSize, style.textDecoration, style.fontWeight, style.boxShadow];
          })];
      });
      const neutral = !notice.querySelector('.distribution-total, .distribution-chip, .case-grade')
        && !document.querySelector('.annotation-note, .missed-detail, .inked, .segment-entry-cue, .segment-card [title]')
        && controls.every(button => button.closest('.segment-unmarked') && button.getAttribute('aria-pressed') === 'false')
        && styles.every(style => style[3] === 'ungraded' && JSON.stringify(style) === JSON.stringify(styles[0]));
      const noHints = controls.every((_, index) => {
        document.querySelectorAll('.segment-select')[index].click();
        return !!document.querySelector('.grader-form') && !document.querySelector('.type-choice input:checked, .feedback-card, .annotation-note, .missed-detail, .case-grade')
          && document.querySelectorAll('.segment-unmarked').length === controls.length;
      });
      rows.push({ neutral, noHints, ids: controls.map(button => button.dataset.segmentId), notice: notice.textContent });
    }
    document.querySelector('.case-card').click();
    window.scrollTo(0, 0);
    return rows;
  })()`);
  results.forEach((row, i) => {
    const ids = REDPEN_CASES[i].segments.map(step => step.id);
    expect(row.neutral && row.noHints && row.notice === results[0].notice && JSON.stringify(row.ids) === JSON.stringify(ids),
      'Unexpected ungraded step cues in ' + REDPEN_CASES[i].title);
  });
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
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  await cdp.send('Emulation.setScrollbarsHidden', { hidden: true });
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
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }]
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
    check(failures, condition, `${label}: ${message}`);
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
  await verifyWorksheets(cdp, expect);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await evaluate(cdp, `document.querySelector('.segment-select').focus()`);
  expect(await evaluate(cdp, `document.querySelector('.segment-select').matches(':focus-visible')`), 'keyboard focus missing from step');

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
  expect(initial.sourceOpen === true, 'source packet is not expanded on the initial worksheet');
  expect(initial.entryCues === 0, `initial worksheet has a biased entry cue on ${initial.entryCues} steps`);
  expect(initial.verdict.includes('Select a step you would challenge.'), `initial verdict prompt mismatch ${initial.verdict}`);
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
  await checkContrast(cdp, expect, 'initial');
  const initialTargets = await evaluate(cdp, targetSizeProbeSource());
  expect(initialTargets.length === 0, `initial target-size probe issues ${JSON.stringify(initialTargets)}`);
  const segmentName = await evaluate(cdp, `(() => {
    const button = document.querySelector('.segment-select');
    return button ? { override: button.getAttribute('aria-label'), text: button.textContent } : null;
  })()`);
  expect(segmentName && !segmentName.override && segmentName.text.includes('coefficients are'), `segment button accessible text missing or overridden ${JSON.stringify(segmentName)}`);
  const tableFit = await evaluate(cdp, tableFitProbeSource());
  expect(tableFit && tableFit.scrollWidth <= tableFit.clientWidth + 1, `error type table horizontal clipping ${JSON.stringify(tableFit)}`);

  // The mobile case switcher shows only on narrow viewports, stays in sync with the active case,
  // and never carries a fault count or answer-key hint in its options.
  const switcher = await evaluate(cdp, `(() => {
    const bar = document.querySelector('.mobile-case-bar');
    const select = document.querySelector('#mobile-case-select');
    const rect = bar ? bar.getBoundingClientRect() : null;
    const shown = bar ? getComputedStyle(bar).display !== 'none' && bar.getClientRects().length > 0 : false;
    return {
      shown,
      width: window.innerWidth,
      options: select ? Array.from(select.options).map((option) => option.textContent) : [],
      value: select ? select.value : '',
      barHeight: rect ? Math.round(rect.height) : 0,
      barBottom: rect ? Math.round(rect.bottom) : 0,
      docTop: rect ? Math.round(rect.top + window.scrollY) : 0,
      sheetTop: Math.round(document.querySelector('.case-workspace').getBoundingClientRect().top)
    };
  })()`);
  expect(switcher.shown === (switcher.width <= 900), `mobile case switcher shown=${switcher.shown} at viewport ${switcher.width}`);
  if (switcher.shown) layoutProbes[label] = { viewport: switcher.width, docTop: switcher.docTop, barHeight: switcher.barHeight };
  if (switcher.shown) {
    expect(switcher.options.length === CASE_COUNT, `mobile case switcher expected ${CASE_COUNT} options, got ${switcher.options.length}`);
    expect(switcher.value === 'algebra-quadratic-audit', `mobile case switcher did not start on the active case: ${switcher.value}`);
    expect(switcher.options.every((text) => /^Case \d+ of \d+: \S/.test(text)), `mobile case switcher option format drifted ${JSON.stringify(switcher.options)}`);
    expect(switcher.options.every((text) => !/(seeded|fault|score|caught|\d+\s*\/\s*\d+)/i.test(text)), `mobile case switcher leaked an answer-key hint ${JSON.stringify(switcher.options)}`);
    expect(switcher.barHeight > 0 && switcher.barHeight <= 44, `mobile case switcher bar is not compact: ${switcher.barHeight}px`);
    expect(switcher.barBottom <= switcher.sheetTop + 1, `mobile case switcher is not above the worksheet ${JSON.stringify(switcher)}`);
    await evaluate(cdp, `(() => {
      const select = document.querySelector('#mobile-case-select');
      select.value = 'chemistry-titration-audit';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(cdp, `document.querySelector('#case-title').textContent.includes('Titration')`, `${label} mobile switcher case change`);
    const switched = await evaluate(cdp, `(() => ({
      value: document.querySelector('#mobile-case-select').value,
      title: document.querySelector('#case-title').textContent,
      totals: document.querySelectorAll('#fault-distribution .distribution-total').length,
      chips: document.querySelectorAll('#fault-distribution .distribution-chip').length,
      sidebarCurrent: document.querySelector('.case-card[aria-current="true"]')?.textContent || ''
    }))()`);
    expect(switched.value === 'chemistry-titration-audit' && switched.title.includes('Titration'), `mobile switcher did not switch the worksheet ${JSON.stringify(switched)}`);
    expect(switched.totals === 0 && switched.chips === 0, `mobile switcher revealed a fault count before reveal ${JSON.stringify(switched)}`);
    expect(switched.sidebarCurrent.includes('Titration'), `sidebar did not follow the mobile switcher ${JSON.stringify(switched)}`);
    await evaluate(cdp, `(() => {
      const select = document.querySelector('#mobile-case-select');
      select.value = 'algebra-quadratic-audit';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(cdp, `document.querySelector('#case-title').textContent.includes('Quadratic')`, `${label} mobile switcher return`);
  }

  await evaluate(cdp, `document.querySelector('[data-segment-id="quad-03"] .segment-select').click()`);
  await waitFor(cdp, `document.querySelector('#grader-content form.grader-form') !== null`, `${label} grader form`);

  // Escape inside the grader form clears the selection like the Clear selection button and
  // returns keyboard focus to the step button, so keyboard users are never trapped in the form.
  await evaluate(cdp, `document.querySelector('#correction-input').focus({ preventScroll: true })`);
  await evaluate(cdp, `document.querySelector('#correction-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await waitFor(cdp, `document.querySelector('#grader-content form.grader-form') === null`, `${label} escape cleared the form`);
  const escapeClear = await evaluate(cdp, `(() => ({
    empty: document.querySelector('#grader-content .empty-state') !== null,
    focusSegment: document.activeElement ? (document.activeElement.dataset.segmentId || '') : '',
    pressed: document.querySelector('[data-segment-id="quad-03"] .segment-select').getAttribute('aria-pressed'),
    selectedCards: document.querySelectorAll('#segments .segment-card.selected').length
  }))()`);
  expect(escapeClear.empty, `Escape did not return the grader to its empty state ${JSON.stringify(escapeClear)}`);
  expect(escapeClear.focusSegment === 'quad-03', `Escape did not return focus to the step button ${JSON.stringify(escapeClear)}`);
  expect(escapeClear.pressed === 'false' && escapeClear.selectedCards === 0, `Escape left the step selected ${JSON.stringify(escapeClear)}`);
  // Reopen the form so the graded flow continues on a fresh pass.
  await evaluate(cdp, `document.querySelector('[data-segment-id="quad-03"] .segment-select').click()`);
  await waitFor(cdp, `document.querySelector('#grader-content form.grader-form') !== null`, `${label} grader form reopened`);

  expect(await evaluate(cdp, `document.getAnimations().length === 0 && getComputedStyle(document.documentElement).scrollBehavior === 'auto'`), 'motion is active under reduced motion');
  if (initial.viewportWidth <= 1220) {
    expect(await evaluate(cdp, `document.activeElement.id === 'grader-heading'`), 'selection did not focus the stacked grader');
    await evaluate(cdp, `document.querySelector('#back-to-step').click()`);
    expect(await evaluate(cdp, `document.activeElement.dataset.segmentId === 'quad-03'`), 'Back to step lost selection');
  }
  await checkContrast(cdp, expect, 'form');
  await evaluate(cdp, `document.querySelector('.type-choice input').focus({ preventScroll: true })`);
  await checkContrast(cdp, expect, 'radio focus');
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
      // The report date is left out, because its milliseconds can read as the rate.
      markdownRate: markdown.some(line => !line.startsWith('Generated ') && /33\\.3/.test(line)),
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

  // Compare the same persisted attempt on a fresh page. Focus and transient ink from
  // submitting a form should not determine the evidence in a saved screenshot.
  await waitFor(cdp, `document.querySelector('#sw-state')?.textContent === 'Available offline.'`, label + ' restored offline state');
  if (initial.viewportWidth > 1220) {
    await evaluate(cdp, `window.scrollTo(0, 0)`);
  } else {
    await evaluate(cdp, `document.querySelector('.segment-correct').scrollIntoView({ block: 'center' })`);
  }
  await capture(cdp, options.screenshotPath);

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
    const confidence = document.querySelector('#confidence-input');
    confidence.value = '55';
    confidence.dispatchEvent(new Event('input', { bubbles: true }));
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
  await checkContrast(cdp, expect, 'false alarm');
  const afterFalseAlarm = await evaluate(cdp, `document.querySelector('.case-result-card')?.textContent || ''`);
  expect(/1 fault caught · 1 false alarm · 0 wrong type marks/.test(afterFalseAlarm), `case results do not show the false alarm made before a reveal: ${afterFalseAlarm}`);
  await evaluate(cdp, `document.querySelector('#finish-case').click()`);

  await waitFor(cdp, `document.querySelector('#finish-confirm').hidden === false`, `${label} finish confirmation for marked case`);
  await evaluate(cdp, `document.querySelector('#finish-confirm-accept').click()`);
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
  expect(revealed.promptHidden, 'finish confirmation stayed open after accepting');

  // The reveal is what makes the seeded totals and the rates reportable.
  await checkContrast(cdp, expect, 'reveal');
  await cdp.send('Emulation.setEmulatedMedia', { media: 'print', features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
  expect(await evaluate(cdp, `(() => {
    document.documentElement.dataset.theme = 'dark';
    const visible = selector => document.querySelector(selector).getClientRects().length > 0;
    const ok = visible('.missed-detail') && visible('.annotation-note') && visible('.progress-dashboard')
      && !visible('.grader-panel') && !visible('.app-header') && !visible('#finish-case')
      && getComputedStyle(document.body).color === 'rgb(0, 0, 0)' && getComputedStyle(document.documentElement).colorScheme === 'light';
    document.documentElement.dataset.theme = 'light';
    return ok;
  })()`), 'print lost evidence, used dark ink settings or showed controls');
  if (options.demo) {
    const pdf = await cdp.send('Page.printToPDF', { printBackground: false, displayHeaderFooter: false });
    const bytes = Buffer.from(pdf.data, 'base64');
    expect(bytes.subarray(0, 5).toString() === '%PDF-' && bytes.length > 20000, 'print produced an empty document');
  }
  await cdp.send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
  const revealedRates = await keyDependentState();
  expect(revealedRates.recall === '33.3%', `recall after the reveal expected 33.3%, got ${revealedRates.recall}`);
  expect(revealedRates.falseAlarm === '75%', `false-alarm avoidance after the reveal expected 75%, got ${revealedRates.falseAlarm}`);
  expect(revealedRates.rows.includes('Sign / algebra | 1/2 | 50% | 0 | 0'), `error type table after the reveal ${JSON.stringify(revealedRates.rows)}`);
  expect(revealedRates.rows.includes('Logical leap | 0/1 | 0% | 0 | 0'), `error type table after the reveal ${JSON.stringify(revealedRates.rows)}`);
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
  await checkContrast(cdp, expect, 'prompt');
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
    return { hidden: block.hidden, whiteSpace: style.whiteSpace, font: style.fontFamily, starts, fits: block.scrollWidth <= block.clientWidth + 1 && block.getBoundingClientRect().right <= document.documentElement.clientWidth };
  })()`);
  const indent = code.starts.map((value) => value - code.starts[0]);
  expect(!code.hidden && /^pre$|preserve nowrap/.test(code.whiteSpace) && /mono/i.test(code.font), `code block style ${JSON.stringify(code)}`);
  expect(indent.length === 6 && indent[1] > 10 && indent[2] === indent[1] && indent[3] > indent[2] && indent[4] > indent[3] && indent[5] === indent[1], `Python indentation collapsed ${JSON.stringify(indent)}`);
  expect(code.fits, 'a line of code is clipped or runs past the page');
  await overflowNow('code case');
  if (options.codeShotPath) {
    await navigateAndWait(cdp, pageUrl);
    await waitFor(cdp, `!document.querySelector('#case-code').hidden && document.querySelector('#sw-state').textContent === 'Available offline.'`, label + ' restored code case');
    await evaluate(cdp, `window.scrollTo(0, 0); document.querySelector('.case-sidebar').scrollTop = document.querySelector('.case-sidebar').scrollHeight`);
    await capture(cdp, options.codeShotPath);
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
    const confidence = document.querySelector('#confidence-input');
    confidence.value = '85';
    confidence.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#grader-content form.grader-form').requestSubmit();
    return true;
  })()`);
  await waitFor(cdp, `document.querySelector('.feedback-card') !== null`, `${label} secondary type feedback`);
  const secondary = await evaluate(cdp, `document.querySelector('.feedback-card').textContent`);
  expect(/Sign \/ algebra is a defensible label for this step and earns full type credit\. The primary label is Conceptual confusion\./.test(secondary), `secondary type feedback ${secondary}`);
  expect(/2 of 2 rubric terms matched\. Not scored\./.test(secondary) && /Reference Repair/.test(secondary), `checklist or reference repair missing ${secondary}`);
  await checkContrast(cdp, expect, 'feedback');
  await overflowNow('feedback');

  await evaluate(cdp, `document.querySelector('#theme-toggle').click()`);
  const darkTheme = await evaluate(cdp, `document.documentElement.dataset.theme`);
  expect(darkTheme === 'dark', `theme toggle did not enter dark mode, got ${darkTheme}`);
  const darkToggle = await evaluate(cdp, `(() => ({ name: document.querySelector('#theme-toggle').getAttribute('aria-label'), pressed: document.querySelector('#theme-toggle').hasAttribute('aria-pressed') }))()`);
  expect(darkToggle.name === 'Switch to light theme' && !darkToggle.pressed, `dark theme toggle misreports its action ${JSON.stringify(darkToggle)}`);
  await checkContrast(cdp, expect, 'dark');
  await evaluate(cdp, `document.querySelector('#theme-toggle').click()`);
  const lightTheme = await evaluate(cdp, `document.documentElement.dataset.theme`);
  expect(lightTheme === 'light', `theme toggle did not return to light mode, got ${lightTheme}`);
  expect((await evaluate(cdp, `document.querySelector('#theme-toggle').getAttribute('aria-label')`)) === 'Switch to dark theme', 'light theme toggle name does not name the dark theme');

  if (options.demo !== false) {
    await evaluate(cdp, `document.querySelector('#demo-button').click()`);
    await waitFor(cdp, `document.querySelector('#catch-first-error') && !document.querySelector('#catch-first-error').disabled`, `${label} Show me first-error action`, 5000);
    await evaluate(cdp, `document.querySelector('[data-segment-id="proj-03"] .segment-select').click()`);
    expect(await evaluate(cdp, `!document.querySelector('.demo-grader p + p, .demo-grader .demo-correction')`), 'tour disclosed a scripted answer before a mark');
    await checkContrast(cdp, expect, 'tour');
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
    await checkContrast(cdp, expect, 'completed tour');
    expect(demoMetrics.precision === '75%', `Show me tour precision expected 75%, got ${demoMetrics.precision}`);
    expect(demoMetrics.recall === '100%', `Show me tour recall expected 100%, got ${demoMetrics.recall}`);
    expect(demoMetrics.avoidance === '75%', `Show me tour false-alarm avoidance expected 75%, got ${demoMetrics.avoidance}`);
    expect(/Show me tour evidence/.test(demoMetrics.mode), 'Show me evidence mode label did not render');

    // P1 #1: after the tour completes, Finish stays disabled throughout demo mode so no
    // practice case answer key can be revealed without locking a real student attempt.
    const finishInDemo = await evaluate(cdp, `(() => ({
      disabled: document.querySelector('#finish-case').disabled,
      mode: document.querySelector('#evidence-mode').textContent
    }))()`);
    expect(finishInDemo.disabled, 'Finish must stay disabled in demo mode after the tour completes');
    expect(/Show me tour evidence/.test(finishInDemo.mode), 'demo mode label missing after tour completion');
    // Clicking Finish in demo mode must not reveal anything.
    await evaluate(cdp, `document.querySelector('#finish-case').click()`);
    await delay(150);
    const afterDemoFinishClick = await evaluate(cdp, `(() => ({
      missed: document.querySelectorAll('.missed-detail').length,
      confirmHidden: document.querySelector('#finish-confirm').hidden,
      total: document.querySelector('#fault-distribution .distribution-total')?.textContent || ''
    }))()`);
    expect(afterDemoFinishClick.missed === 0 && afterDemoFinishClick.confirmHidden, `Finish click in demo mode revealed answers ${JSON.stringify(afterDemoFinishClick)}`);

    // Export the demo evidence while still in demo mode on the scripted case.
    await installExportProbe(cdp);
    await evaluate(cdp, `document.querySelector('#export-json').click()`);
    await waitFor(cdp, `window.__redpenExportProbe && window.__redpenExportProbe.length === 1`, `${label} demo export capture`);
    const demoExportCount = await evaluate(cdp, `(async () => {
      const blob = window.__redpenExportProbe[0];
      const report = JSON.parse(await blob.text());
      return { annotations: report.annotations.length, completedCases: report.summary.completedCases };
    })()`, true);
    expect(demoExportCount.annotations === 4, `demo export expected 4 demo annotations, got ${JSON.stringify(demoExportCount)}`);
    expect(demoExportCount.completedCases === 1, `demo export expected one isolated demo completion, got ${JSON.stringify(demoExportCount)}`);

    // P1 #1: selecting a different case while in demo mode must leave demo mode first,
    // so demo state can never be used to reveal another case's answer key.
    await evaluate(cdp, `Array.from(document.querySelectorAll('.case-card')).find((button) => button.textContent.includes('Civic passage')).click()`);
    await waitFor(cdp, `document.querySelector('#case-title').textContent.includes('Civic passage')`, 'demo cross-case selection');
    const crossCaseState = await evaluate(cdp, `(() => ({
      missed: document.querySelectorAll('.missed-detail').length,
      mode: document.querySelector('#evidence-mode').textContent,
      finishDisabled: document.querySelector('#finish-case').disabled
    }))()`);
    expect(crossCaseState.missed === 0, 'Show me tour completion must not reveal an unrelated case');
    expect(/Student evidence/.test(crossCaseState.mode), `selecting another case in demo mode must return to student evidence, got ${JSON.stringify(crossCaseState)}`);
    expect(!crossCaseState.finishDisabled, 'Finish should be enabled again in student mode on an unrevealed case');

    // P1 #2: a pending finish confirmation must not survive entering Show me.
    // Select an unmarked case, open its finish confirmation, then enter the tour.
    await evaluate(cdp, `Array.from(document.querySelectorAll('.case-card')).find((button) => button.textContent.includes('Optimization audit')).click()`);
    await waitFor(cdp, `document.querySelector('#case-title').textContent.includes('Optimization audit')`, `${label} P1-2 unmarked case selection`);
    await evaluate(cdp, `document.querySelector('#finish-case').click()`);
    await waitFor(cdp, `document.querySelector('#finish-confirm').hidden === false`, `${label} P1-2 pre-demo confirmation open`);
    const confirmBeforeDemo = await evaluate(cdp, `document.querySelector('#finish-confirm').hidden`);
    expect(confirmBeforeDemo === false, 'P1 #2 setup: confirmation should be open before entering demo');
    await evaluate(cdp, `document.querySelector('#demo-button').click()`);
    await waitFor(cdp, `document.querySelector('#catch-first-error') && !document.querySelector('#catch-first-error').disabled`, `${label} P1-2 demo reentry`, 5000);
    const confirmAfterDemoEntry = await evaluate(cdp, `(() => ({
      hidden: document.querySelector('#finish-confirm').hidden,
      missed: document.querySelectorAll('.missed-detail').length,
      mode: document.querySelector('#evidence-mode').textContent
    }))()`);
    expect(confirmAfterDemoEntry.hidden, 'P1 #2: finish confirmation survived entering Show me');
    expect(confirmAfterDemoEntry.missed === 0, `P1 #2: entering Show me revealed answers ${JSON.stringify(confirmAfterDemoEntry)}`);
    expect(/Show me tour evidence/.test(confirmAfterDemoEntry.mode), 'P1 #2: demo mode label missing after reentry');
    // The accepted confirmation must not fire after entering demo mode.
    await evaluate(cdp, `document.querySelector('#finish-confirm-accept').click()`);
    await delay(150);
    const afterGhostAccept = await evaluate(cdp, `(() => ({
      missed: document.querySelectorAll('.missed-detail').length,
      mode: document.querySelector('#evidence-mode').textContent
    }))()`);
    expect(afterGhostAccept.missed === 0, `P1 #2: ghost confirmation accept revealed answers ${JSON.stringify(afterGhostAccept)}`);
    expect(/Show me tour evidence/.test(afterGhostAccept.mode), 'P1 #2: ghost accept exited demo mode');

    // Return to student evidence and verify no demo reveal leaked into student state.
    await evaluate(cdp, `document.querySelector('#return-student').click()`);
    await waitFor(cdp, `document.querySelector('#evidence-mode').textContent.includes('Student evidence')`, 'return to student evidence');
    await evaluate(cdp, `Array.from(document.querySelectorAll('.case-card')).find((button) => button.textContent.includes('Horizontal launch')).click()`);
    await waitFor(cdp, `document.querySelector('#case-title').textContent.includes('Horizontal launch')`, 'student physics case selection');
    const leakedDemoReveal = await evaluate(cdp, `document.querySelectorAll('.missed-detail').length`);
    expect(leakedDemoReveal === 0, 'Show me tour reveal must not leak into student evidence');
    // The student physics case must still be fully gradeable: no locks from demo state.
    const studentGradeable = await evaluate(cdp, `(() => ({
      finishDisabled: document.querySelector('#finish-case').disabled,
      missed: document.querySelectorAll('.missed-detail').length,
      locked: document.querySelectorAll('.locked-attempt').length,
      mode: document.querySelector('#evidence-mode').textContent
    }))()`);
    expect(!studentGradeable.finishDisabled && studentGradeable.missed === 0 && studentGradeable.locked === 0, `student case must stay gradeable after demo ${JSON.stringify(studentGradeable)}`);
    expect(/Student evidence/.test(studentGradeable.mode), 'student evidence mode label missing after demo');
    await waitFor(cdp, `(document.querySelector('#evidence-mode')?.textContent || '').includes('Student evidence')`, `${label} return to student evidence`);
  }

  // Exercise the remaining stamp and the correction form in both themes without altering captured evidence.
  await evaluate(cdp, `(() => {
    document.querySelectorAll('.case-card')[1].click();
    document.querySelector('[data-segment-id="proj-03"] .segment-select').click();
    document.querySelector('input[value="sign-algebra"]').click();
    document.querySelector('#correction-input').value = 'Convert metres to centimetres by multiplying by 100.';
    const confidence = document.querySelector('#confidence-input');
    confidence.value = '70';
    confidence.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.grader-form').requestSubmit();
  })()`);
  expect(await evaluate(cdp, `Boolean(document.querySelector('.status-wrong-type'))`), 'wrong type stamp did not appear');
  await checkContrast(cdp, expect, 'wrong type');
  const finalA11y = await evaluate(cdp, accessibilityProbeSource());
  expect(finalA11y.length === 0, `final accessibility probe issues ${JSON.stringify(finalA11y)}`);
  await checkContrast(cdp, expect, 'final');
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
    check(failures, offlineState.cases === CASE_COUNT, `${label}: offline replay rendered ${offlineState.cases} cases instead of ${CASE_COUNT}`);
    check(failures, offlineState.segments >= 6, `${label}: offline replay rendered ${offlineState.segments} segments`);
    check(failures, offlineState.title, `${label}: offline replay did not render a case title`);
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
      check(failures, stalledCases === CASE_COUNT, `${label}: a stalling origin rendered ${stalledCases} cases instead of the cached ${CASE_COUNT}`);
      check(failures, measurements.stalledOriginLoadMs < ORIGIN_STALL_MS,
        `${label}: a stalling origin took ${measurements.stalledOriginLoadMs} ms to load the cached app`);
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
      check(failures, unavailableCases === CASE_COUNT, `${label}: a 503 origin rendered ${unavailableCases} cases instead of the cached ${CASE_COUNT}`);
      check(failures, !/origin unavailable/.test(bodyText), `${label}: the origin error page replaced the cached app`);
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
  check(failures, overflow.scrollWidth <= overflow.clientWidth + 1, `${label}: horizontal page overflow ${overflow.scrollWidth} wider than ${overflow.clientWidth}`);
  check(failures, !overflow.overflowElements.length, `${label}: unclipped overflowing elements ${JSON.stringify(overflow.overflowElements)}`);
  const tableFit = await evaluate(cdp, tableFitProbeSource());
  check(failures, tableFit && tableFit.scrollWidth <= tableFit.clientWidth + 1, `${label}: error type table horizontal clipping ${JSON.stringify(tableFit)}`);
  const a11y = await evaluate(cdp, accessibilityProbeSource());
  check(failures, !a11y.length, `${label}: accessibility probe issues ${JSON.stringify(a11y)}`);
  const audit = await evaluate(cdp, `(() => ({
    sourceOpen: document.querySelector('.source-details')?.open,
    entryCues: document.querySelectorAll('.segment-entry-cue').length,
    verdict: document.querySelector('#grader-content')?.textContent || '',
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    workspaceTop: document.querySelector('.workspace')?.getBoundingClientRect().top,
    sidebarTop: document.querySelector('.case-sidebar')?.getBoundingClientRect().top,
    switcherShown: (() => {
      const bar = document.querySelector('.mobile-case-bar');
      return bar ? getComputedStyle(bar).display !== 'none' && bar.getClientRects().length > 0 : false;
    })(),
    steps: Array.from(document.querySelectorAll('#segments .segment-card')).slice(0, 3).map((card) => {
      const rect = card.getBoundingClientRect();
      return { id: card.dataset.segmentId, top: Math.round(rect.top), bottom: Math.round(rect.bottom) };
    })
  }))()`);
  check(failures, audit.sourceOpen === true, `${label}: source packet is not expanded`);
  check(failures, audit.entryCues === 0, `${label}: biased entry cue appears on ${audit.entryCues} steps`);
  check(failures, audit.verdict.includes('Select a step you would challenge.'), `${label}: initial verdict prompt mismatch ${audit.verdict}`);
  check(failures, audit.viewportWidth > 768 || audit.workspaceTop < audit.sidebarTop, `${label}: worksheet does not precede the case directory ${JSON.stringify(audit)}`);
  check(failures, audit.switcherShown === (audit.viewportWidth <= 900), `${label}: mobile case switcher shown=${audit.switcherShown} at viewport ${audit.viewportWidth}`);
  if (options.firstFold) {
    const ids = audit.steps.map((step) => step.id);
    const expected = ['quad-01', 'quad-02', 'quad-03'];
    check(failures, JSON.stringify(ids) === JSON.stringify(expected), `${label}: landing steps changed ${JSON.stringify(ids)}`);
    check(failures, audit.steps.length === 3 && audit.steps.every(step => step.top >= 0 && step.bottom <= audit.viewportHeight + 1),
      `${label}: Steps 1 to 3 are not all above the ${audit.viewportHeight}px fold ${JSON.stringify(audit.steps)}`);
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
      await waitFor(cdp, `document.querySelector('#sw-state')?.textContent === 'Available offline.'`, label + ' offline readiness');
      await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
      await capture(cdp, screenshotPath.replace(/\.png$/, '-initial.png'));
    }
    const failures = await verifyCoreFlow(cdp, label, { demo, screenshotPath, codeShotPath: screenshotPath && screenshotPath.replace(/\.png$/, '-code.png') });
    errors.push(...failures);
    if (url.startsWith('http') && demo) {
      errors.push(...await verifyOfflineReplay(cdp, url, label));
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

// Probes the open teacher dialog. Every control needs a 44px target on a phone, and nothing may be
// wider than the dialog, which would otherwise hide behind its own scrolling.
function dialogProbeSource() {
  return `(() => {
    const dialog = document.querySelector('dialog[open]');
    if (!dialog) return null;
    const box = dialog.getBoundingClientRect();
    const visible = Array.from(dialog.querySelectorAll('*')).filter(node => node.getClientRects().length && node.getBoundingClientRect().width > 1);
    const small = visible.filter(node => node.matches('button, input, select, textarea, summary')).map(node => (node.type === 'checkbox' ? node.closest('label') : node))
      .filter(node => { const rect = node.getBoundingClientRect(); return rect.height < 43.9 || rect.width < 43.9; }).map(node => (node.id || node.textContent).slice(0, 40));
    const wide = visible.filter(node => !node.matches('option')).filter(node => { const rect = node.getBoundingClientRect(); return rect.right > box.right + 1 || rect.left < box.left - 1; }).map(node => node.id || node.className || node.tagName);
    return { small, wide, scrollWidth: dialog.scrollWidth, clientWidth: dialog.clientWidth, left: box.left, right: box.right,
      pageWidth: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth,
      focusInside: dialog.contains(document.activeElement), afterTitle: dialog.querySelector('.dialog-head').nextElementSibling.tagName };
  })()`;
}

async function verifyTeacherTools({ chrome, url, label, viewport, shots, peer }) {
  const failures = [];
  const expect = (condition, message) => check(failures, condition, `${label}: ${message}`);
  const cdp = await prepareTarget(chrome, url, viewport, failures, label);
  const http = url.startsWith('http');
  const run = (body) => evaluate(cdp, `(() => { ${body} })()`);
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const upload = (selector, files) => run(`
    const transfer = new DataTransfer();
    for (const [name, text] of ${JSON.stringify(files)}) transfer.items.add(new File([text], name, { type: 'application/json' }));
    const input = document.querySelector(${JSON.stringify(selector)});
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));`);
  const lastExport = () => evaluate(cdp, `window.__redpenExportProbe.at(-1).text()`, true);
  const cards = () => evaluate(cdp, `document.querySelectorAll('#case-list .case-card').length`);
  const probeDialog = async (stage) => {
    const probe = await evaluate(cdp, dialogProbeSource());
    expect(probe && probe.focusInside, `${stage} focus is not inside the dialog`);
    expect(probe.scrollWidth <= probe.clientWidth && !probe.wide.length, `${stage} dialog overflow ${JSON.stringify(probe)}`);
    expect(probe.pageWidth <= probe.viewport && probe.left >= -1 && probe.right <= probe.viewport + 1, `${stage} dialog leaves the page ${JSON.stringify(probe)}`);
    expect(!viewport.mobile || !probe.small.length, `${stage} touch targets under 44px ${JSON.stringify(probe.small)}`);
    await checkContrast(cdp, (condition, message) => expect(condition, message), stage, 'dialog[open]');
  };
  const reset = async (target = url) => {
    await run(`localStorage.removeItem('redpen.progress.v1'); localStorage.removeItem('redpen.custom-cases.v1');`);
    // A hash-only change would not reload the document, so leave the page first.
    await navigateAndWait(cdp, 'about:blank');
    await navigateAndWait(cdp, target);
    await waitFor(cdp, `document.querySelectorAll('#case-list .case-card').length >= ${CASE_COUNT}`, `${label} case list`);
    await installExportProbe(cdp);
  };
  const title = 'Warm-up <img src=x onerror=alert(1)> check';
  try {
    await navigateAndWait(cdp, url);
    await reset();

    await click('#open-author');
    const blank = await evaluate(cdp, dialogProbeSource());
    expect(blank && !['P', 'SPAN'].includes(blank.afterTitle), `helper copy sits under the dialog title ${JSON.stringify(blank)}`);
    await run(`document.querySelector('#author-form').requestSubmit()`);
    const invalid = await run(`return { errors: document.querySelectorAll('#author-errors li').length, focus: document.activeElement.id, described: Boolean(document.getElementById(document.activeElement.getAttribute('aria-describedby'))), stored: localStorage.getItem('redpen.custom-cases.v1') };`);
    expect(invalid.errors === 6 && invalid.focus === 'author-title' && invalid.described && invalid.stored === null, `a blank case was not refused clearly ${JSON.stringify(invalid)}`);
    await probeDialog('author errors');
    await click('#author-example');
    await run(`document.querySelector('#author-title').value = ${JSON.stringify(title)}; document.querySelector('#author-dialog').scrollTop = 0;`);
    await probeDialog('author form');
    if (shots) {
      await run(`document.querySelector('#author-title').value = 'Linear equation warm-up'; document.querySelector('#author-status').textContent = ''; document.activeElement.blur(); document.querySelector('#author-dialog').scrollTop = 0;`);
      await capture(cdp, shots.author);
      await run(`document.querySelector('#author-title').value = ${JSON.stringify(title)};`);
    }
    await run(`document.querySelector('#author-form').requestSubmit()`);
    const saved = await run(`
      const card = document.querySelector('#case-list li:last-child .case-card');
      return { cards: document.querySelectorAll('#case-list .case-card').length, option: document.querySelector('#mobile-case-select option:last-child').textContent,
        card: card.textContent, injected: document.querySelectorAll('img[src="x"]').length, focus: document.activeElement.textContent, rows: document.querySelectorAll('.saved-case').length };`);
    expect(saved.cards === CASE_COUNT + 1 && saved.rows === 1 && saved.focus === 'Open', `the custom case was not saved ${JSON.stringify(saved)}`);
    expect(saved.option === `Case ${CASE_COUNT + 1} of ${CASE_COUNT + 1}: ${title}` && saved.injected === 0, `the custom title is not plain text ${JSON.stringify(saved)}`);
    expect(!/fault|error|seeded/i.test(saved.card.replace(title, '')) && saved.card.includes('Not graded yet'), `the case list leaks the answer key ${saved.card}`);
    await run(`document.querySelectorAll('.saved-case .button')[1].click()`);
    const share = await run(`const field = document.querySelector('.saved-case input'); return { link: field && field.value, text: document.querySelector('.saved-case').textContent };`);
    expect(http ? share.link?.startsWith(url + '#case=1.') : !share.link && share.text.includes('only work on this computer'), `share link state ${JSON.stringify(share).slice(0, 200)}`);
    await probeDialog('author saved');
    await run(`document.querySelectorAll('.saved-case .button')[2].click()`);
    const caseFile = await lastExport();
    expect(JSON.parse(caseFile).title === title && JSON.parse(caseFile).steps.length === 4, 'the exported case file is wrong');

    await run(`document.querySelector('.saved-case .button').click()`);
    const opened = await run(`return { dialogs: document.querySelectorAll('dialog[open]').length, title: document.querySelector('#case-title').textContent, notice: document.querySelector('#fault-distribution').textContent, source: getComputedStyle(document.querySelector('.source-details')).display, steps: document.querySelectorAll('.segment-unmarked').length };`);
    expect(opened.dialogs === 0 && opened.title === title && opened.steps === 4 && opened.source === 'none', `the custom case did not open ${JSON.stringify(opened)}`);
    const inFolder = await run(`const card = document.querySelector('.case-card[aria-current="true"]').getBoundingClientRect(); const folder = document.querySelector('.case-sidebar').getBoundingClientRect(); return card.top >= folder.top - 1 && card.bottom <= folder.bottom + 1;`);
    expect(inFolder, 'the open custom case is out of view in the case folder');
    expect(/stay hidden until you finish/.test(opened.notice), `the custom case leaks its fault count ${opened.notice}`);
    await run(`
      document.querySelectorAll('.segment-select')[2].click();
      const type = document.querySelector('input[name="error-type"][value="sign-algebra"]');
      type.checked = true; type.dispatchEvent(new Event('change', { bubbles: true }));
      const confidence = document.querySelector('#confidence-input');
      confidence.value = '90'; confidence.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#correction-input').value = 'Add 12 to both sides so x = 17.';
      document.querySelector('.grader-form').requestSubmit();`);
    const feedback = await run(`return document.querySelector('.feedback-card').textContent;`);
    expect(/Correct faulty step/.test(feedback) && /2 of 2 rubric terms matched/.test(feedback), `custom feedback ${feedback}`);
    await run(`document.querySelector('#finish-case').click(); document.querySelector('#finish-confirm-accept').click();`);
    const revealed = await run(`return { text: document.querySelector('#fault-distribution').textContent, missed: document.querySelectorAll('.missed-detail').length };`);
    expect(revealed.text.includes('2 seeded faults') && revealed.missed === 1, `custom reveal ${JSON.stringify(revealed)}`);
    const pageOverflow = await evaluate(cdp, overflowProbeSource());
    expect(pageOverflow.scrollWidth <= pageOverflow.clientWidth + 1 && !pageOverflow.overflowElements.length, `custom case overflow ${JSON.stringify(pageOverflow)}`);
    await run(`document.querySelector('#student-code').value = 'row-7'; document.querySelector('#student-code').dispatchEvent(new Event('input')); document.querySelector('#export-json').click();`);
    const studentReport = await lastExport();
    await navigateAndWait(cdp, url);
    await installExportProbe(cdp);
    expect(await run(`return document.querySelector('#case-title').textContent === ${JSON.stringify(title)} && document.querySelectorAll('.annotation-note').length === 1;`), 'the custom case or its mark did not survive a reload');

    await click('#open-class');
    await click('#class-sample');
    const cohort = await run(`return { badge: document.querySelector('#class-badge').textContent, shown: document.querySelector('#class-badge').getClientRects().length > 0,
      rows: document.querySelectorAll('#class-table-body tr').length, heading: document.querySelector('#class-reteach-heading').textContent, students: document.querySelector('#class-figures dd').textContent };`);
    expect(cohort.shown && cohort.badge === 'Synthetic sample class, not a real pilot', `synthetic label missing ${JSON.stringify(cohort)}`);
    expect(cohort.rows === 7 && cohort.students === '24' && cohort.heading === 'Reteach Step 6 tomorrow', `class table ${JSON.stringify(cohort)}`);
    await probeDialog('class insight');
    if (shots) {
      await run(`document.activeElement.blur(); document.querySelector('#class-dialog').scrollTop = 0;`);
      await capture(cdp, shots.cohort);
    }

    // P1-1: Class Insight must print on strictly one page on both US Letter and A4, in light and
    // dark modes, with the Reteach Card visible and the legacy .class-reteach block hidden.
    const cardState = await run(`return { cardVisible: !document.querySelector('#reteach-card').hidden };`);
    expect(cardState.cardVisible, `reteach card should be visible for the synthetic cohort ${JSON.stringify(cardState)}`);

    for (const scheme of ['light', 'dark']) {
      await cdp.send('Emulation.setEmulatedMedia', { media: 'print', features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: scheme }] });
      await evaluate(cdp, `document.documentElement.dataset.theme = ${JSON.stringify(scheme)}; document.body.dataset.printDesk = 'class';`);
      const printLegacyHidden = await evaluate(cdp, `getComputedStyle(document.querySelector('#class-dialog .class-reteach')).display === 'none'`);
      expect(printLegacyHidden, `class insight ${scheme} print still shows the legacy .class-reteach block`);
      for (const [paperName, paperWidth, paperHeight] of [['letter', 8.5, 11], ['a4', 8.268, 11.693]]) {
        const pdf = await cdp.send('Page.printToPDF', {
          printBackground: false,
          displayHeaderFooter: false,
          paperWidth,
          paperHeight,
          marginTop: 0.25,
          marginBottom: 0.25,
          marginLeft: 0.25,
          marginRight: 0.25
        });
        const bytes = Buffer.from(pdf.data, 'base64');
        const pages = countPdfPages(bytes);
        expect(bytes.subarray(0, 5).toString() === '%PDF-' && bytes.length > 10000, `class insight ${paperName} ${scheme} produced an empty PDF`);
        expect(pages === 1, `class insight ${paperName} ${scheme} printed ${pages} pages instead of 1`);
      }
    }
    await cdp.send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
    await evaluate(cdp, `document.documentElement.dataset.theme = 'light'; delete document.body.dataset.printDesk;`);

    // P1-2: Classroom Projector Mode must be genuinely blind. Before Reveal, the dialog text and
    // the copied discussion prompt must contain zero answer-key spoilers: no catch rate, no miss
    // count, no fault label, no error type, no reference repair. After Reveal, the answer key,
    // stats, and full prompt return cleanly.
    await run(`
      window.__clipboardCapture = [];
      if (!navigator.clipboard) {
        Object.defineProperty(navigator, 'clipboard', { value: {}, configurable: true });
      }
      navigator.clipboard.writeText = async (text) => { window.__clipboardCapture.push(text); };
    `);
    await click('#reteach-card-project');
    const blindState = await run(`
      const dialog = document.querySelector('#class-dialog');
      const card = document.querySelector('#reteach-card');
      const visible = (el) => el && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
      const tableSection = document.querySelector('#class-dialog .class-table').closest('section');
      return {
        blindClass: dialog.classList.contains('projector-blind'),
        statsHidden: document.querySelector('#reteach-card-stats').hidden,
        answerHidden: document.querySelector('#reteach-card-answer').hidden,
        tableHidden: !visible(tableSection),
        figuresHidden: !visible(document.querySelector('#class-dialog .class-figures')),
        legacyHidden: !visible(document.querySelector('#class-dialog .class-reteach')),
        cardVisible: !card.hidden && visible(card),
        projectLabel: document.querySelector('#reteach-card-project').textContent,
        dialogText: dialog.innerText,
        cardText: card.innerText
      };`);
    expect(blindState.blindClass, 'projector-blind class missing on the dialog');
    expect(blindState.statsHidden, 'stats row must be hidden in blind mode');
    expect(blindState.answerHidden, 'answer key must be hidden in blind mode');
    expect(blindState.tableHidden, 'keyed class table must be hidden in blind mode');
    expect(blindState.figuresHidden, 'class figures must be hidden in blind mode');
    expect(blindState.legacyHidden, 'legacy reteach block must be hidden in blind mode');
    expect(blindState.cardVisible, 'reteach card must stay visible in blind mode');
    expect(blindState.projectLabel === 'Reveal reference repair', `project button should offer Reveal, got ${blindState.projectLabel}`);
    // The full dialog text must carry zero answer-key spoilers.
    for (const spoiler of ['Catch rate', 'catch rate', 'missed this seeded fault', 'Seeded error', 'Logical leap', 'Sign error', 'Reference repair', '17 of 24', '29.2%', 'Mean confidence', 'Overconfidence gap', 'False-alarm rate']) {
      expect(!blindState.dialogText.includes(spoiler), `blind dialog leaks spoiler: ${spoiler}`);
    }
    // The card text must also be clean.
    for (const spoiler of ['Catch rate', 'missed', 'Seeded error', 'Logical leap', 'Reference repair', '17 of 24', 'Mean confidence']) {
      expect(!blindState.cardText.includes(spoiler), `blind card leaks spoiler: ${spoiler}`);
    }
    // The card must still show the student-safe view: prompt, source, step, question.
    expect(blindState.cardText.includes('What would you challenge here, and why?'), 'blind card must show the discussion question');
    // Copy the discussion prompt in blind mode and verify zero spoilers.
    await click('#reteach-card-copy');
    const blindCopy = await run(`return window.__clipboardCapture.at(-1) || '';`);
    expect(blindCopy.length > 0, 'blind copy produced no clipboard text');
    for (const spoiler of ['Class blind spot', 'missed this seeded fault', 'Catch rate', 'catch rate', 'Mean confidence', 'Reference repair', 'Seeded error', 'Logical leap', '17 of 24', 'False-alarm rate']) {
      expect(!blindCopy.includes(spoiler), `blind clipboard leaks spoiler: ${spoiler}`);
    }
    expect(blindCopy.includes('What would you challenge here, and why?'), 'blind clipboard must include the discussion question');
    expect(blindCopy.includes('Synthetic sample class, not a real pilot'), 'blind clipboard must carry the synthetic disclosure');
    // Now Reveal and verify the answer key, stats, and full prompt return.
    await click('#reteach-card-project');
    const revealedState = await run(`
      const dialog = document.querySelector('#class-dialog');
      return {
        blindClass: dialog.classList.contains('projector-blind'),
        statsHidden: document.querySelector('#reteach-card-stats').hidden,
        answerHidden: document.querySelector('#reteach-card-answer').hidden,
        projectLabel: document.querySelector('#reteach-card-project').textContent,
        answerText: document.querySelector('#reteach-card-answer').innerText
      };`);
    expect(!revealedState.blindClass, 'projector-blind class must be removed after Reveal');
    expect(!revealedState.statsHidden, 'stats row must return after Reveal');
    expect(!revealedState.answerHidden, 'answer key must return after Reveal');
    expect(revealedState.projectLabel === 'Project for class', `project button should offer Project after Reveal, got ${revealedState.projectLabel}`);
    expect(revealedState.answerText.includes('Seeded error') || revealedState.answerText.includes('Logical leap'), 'revealed answer key must show the error type');
    // Copy after Reveal must include the class blind spot and reference repair.
    await click('#reteach-card-copy');
    const revealedCopy = await run(`return window.__clipboardCapture.at(-1) || '';`);
    expect(revealedCopy.includes('Class blind spot'), 'revealed clipboard must include the class blind spot');
    expect(revealedCopy.includes('Reference repair'), 'revealed clipboard must include the reference repair');

    // P1-3: Three-state print PDF text assertions. (a) Synthetic cohort prints its badge and
    // card. (b) After Clear class, the PDF carries zero old cohort rows. (c) After importing a
    // one-student perfectly completed Screening case, the PDF carries zero synthetic badge and
    // zero old quadratic repair above the screening table.
    const printPdfText = async () => {
      await cdp.send('Emulation.setEmulatedMedia', { media: 'print', features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
      await evaluate(cdp, `document.body.dataset.printDesk = 'class';`);
      const pdf = await cdp.send('Page.printToPDF', { printBackground: false, displayHeaderFooter: false, paperWidth: 8.5, paperHeight: 11, marginTop: 0.25, marginBottom: 0.25, marginLeft: 0.25, marginRight: 0.25 });
      await cdp.send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
      await evaluate(cdp, `delete document.body.dataset.printDesk;`);
      const bytes = Buffer.from(pdf.data, 'base64');
      return { pages: countPdfPages(bytes), text: await extractPdfText(bytes) };
    };

    // State (a): synthetic cohort loaded. PDF must carry the synthetic badge and reteach card.
    const stateA = await printPdfText();
    expect(stateA.pages === 1, `state (a) printed ${stateA.pages} pages instead of 1`);
    expect(stateA.text.includes('synthetic sample class'), 'state (a) PDF missing the synthetic badge');
    expect(stateA.text.includes("tomorrow's reteach card") || stateA.text.includes('reteach card'), 'state (a) PDF missing the reteach card');

    await click('#class-csv');
    const csv = await lastExport();
    expect(csv.trim().split('\n').slice(1).every(line => line.startsWith('"Synthetic sample class, not a real pilot",')), 'a class CSV row lost its synthetic label');
    await click('#class-markdown');
    expect((await lastExport()).includes('**Synthetic sample class, not a real pilot**'), 'the class Markdown lost its synthetic label');

    // State (b): after Clear class. DOM must be emptied and the PDF must carry zero old rows.
    await click('#class-clear');
    const clearedDom = await run(`return {
      rows: document.querySelectorAll('#class-table-body tr').length,
      figures: document.querySelectorAll('#class-figures > div').length,
      badgeText: document.querySelector('#class-badge').textContent,
      cardPrompt: document.querySelector('#reteach-card-prompt').textContent,
      cardHidden: document.querySelector('#reteach-card').hidden,
      resultsHidden: document.querySelector('#class-results').hidden
    };`);
    expect(clearedDom.rows === 0, 'clear class left stale table rows in the DOM');
    expect(clearedDom.figures === 0, 'clear class left stale figures in the DOM');
    expect(clearedDom.badgeText === '', 'clear class left stale badge text in the DOM');
    expect(clearedDom.cardPrompt === '', 'clear class left stale card prompt in the DOM');
    expect(clearedDom.cardHidden, 'clear class did not hide the reteach card');
    expect(clearedDom.resultsHidden, 'clear class did not hide the results area');
    const stateB = await printPdfText();
    expect(!stateB.text.includes('synthetic sample class'), 'state (b) PDF still prints the synthetic badge');
    expect(!stateB.text.includes('quadratic'), 'state (b) PDF still prints old quadratic rows');
    expect(!stateB.text.includes('catch rate'), 'state (b) PDF still prints old catch rates');
    expect(!stateB.text.includes('reteach card'), 'state (b) PDF still prints the old reteach card');

    await upload('#class-files', [['row-7.json', studentReport], ['row-7-again.json', studentReport], ['broken.json', '{']]);
    await waitFor(cdp, `document.querySelector('#class-status').textContent === 'The class has 1 student.'`, `${label} report upload`);
    const real = await run(`return { badge: document.querySelector('#class-badge').hidden, rows: document.querySelectorAll('#class-table-body tr').length, problems: document.querySelectorAll('#class-problems li').length, heading: document.querySelector('#class-reteach-heading').textContent, focusable: document.querySelector('#class-case').value };`);
    expect(real.badge && real.rows === 4 && real.problems === 2 && real.heading === 'Reteach Step 4 tomorrow' && real.focusable.startsWith('custom-'), `imported class ${JSON.stringify(real)}`);

    // State (c): after importing a real student report. The PDF must carry zero synthetic badge
    // and zero old quadratic repair above the new table.
    const stateC = await printPdfText();
    expect(!stateC.text.includes('synthetic sample class'), 'state (c) PDF still prints the synthetic badge');
    expect(!stateC.text.includes('17 of 24'), 'state (c) PDF still prints old synthetic miss counts');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor(cdp, `!document.querySelector('dialog[open]')`, `${label} Escape closes the dialog`);
    expect(await run(`return document.activeElement.id === 'open-class';`), 'closing the dialog did not return focus to its button');

    await click('#open-author');
    await run(`document.querySelector('.saved-case .danger-action').click()`);
    expect(await cards() === CASE_COUNT + 1, 'Delete skipped its confirmation');
    await run(`document.querySelector('.saved-case .danger-action').click()`);
    const deleted = await run(`const progress = JSON.parse(localStorage.getItem('redpen.progress.v1')); return { cards: document.querySelectorAll('#case-list .case-card').length, options: document.querySelectorAll('#mobile-case-select option').length, marks: progress.annotations.length, done: Object.keys(progress.completedCases).length, title: document.querySelector('#case-title').textContent };`);
    expect(deleted.cards === CASE_COUNT && deleted.options === CASE_COUNT && deleted.marks === 0 && deleted.done === 0 && deleted.title === 'Quadratic answer audit', `delete left something behind ${JSON.stringify(deleted)}`);

    const clean = { schema: 'redpen-case/v1', title: 'All correct', subject: 'Algebra', prompt: 'Check 2 + 2.', steps: ['Start with 2.', 'Add 2.', 'The sum is 4.'].map(text => ({ text, fault: null })) };
    await upload('#author-import', [['clean.json', JSON.stringify(clean)]]);
    await waitFor(cdp, `document.querySelectorAll('.saved-case').length === 1`, `${label} case import`);
    expect(!(await run(`return document.querySelector('.saved-case').textContent;`)).includes('Edit a copy'), 'an imported case can be opened in the answer-key form');
    await run(`document.querySelector('.saved-case .button').click(); document.querySelector('#finish-case').click(); document.querySelector('#finish-confirm-accept').click();`);
    const restraint = await run(`return document.querySelector('#fault-distribution').textContent;`);
    expect(restraint.includes('100%') && restraint.includes('No seeded faults'), `a clean custom case did not score 100 ${restraint}`);

    if (http) {
      await reset(share.link);
      const linked = await run(`return { title: document.querySelector('#case-title').textContent, hash: location.hash, cards: document.querySelectorAll('#case-list .case-card').length, revealed: document.querySelectorAll('.distribution-total').length };`);
      expect(linked.title === title && linked.hash === '' && linked.cards === CASE_COUNT + 1 && linked.revealed === 0, `the student link did not open the case ${JSON.stringify(linked)}`);
      await run(`location.hash = ${JSON.stringify(new URL(share.link).hash.slice(0, -9))};`);
      await waitFor(cdp, `!document.querySelector('#link-problem').hidden`, `${label} damaged link notice`);
      expect(await cards() === CASE_COUNT + 1, 'a damaged link changed the case list');
      await run(`location.hash = ${JSON.stringify(new URL(share.link).hash)};`);
      await waitFor(cdp, `document.querySelector('#link-problem').hidden && location.hash === ''`, `${label} link opened in place`);
      expect(await cards() === CASE_COUNT + 1, 'opening the same link twice added a second copy');
    }
    if (peer) {
      const other = await prepareTarget(chrome, url, viewport, failures, `${label} second tab`);
      try {
        await navigateAndWait(other, url);
        await click('#open-author');
        await upload('#author-import', [['clean.json', JSON.stringify(clean)]]);
        await waitFor(other, `document.querySelectorAll('#case-list .case-card').length === ${CASE_COUNT + 2}`, `${label} second tab sync`);
        // The other tab has the case open when it is deleted here.
        await evaluate(other, `document.querySelector('#case-list li:last-child .case-card').click()`);
        await run(`document.querySelectorAll('.saved-case')[1].querySelector('.danger-action').click(); document.querySelectorAll('.saved-case')[1].querySelector('.danger-action').click();`);
        await waitFor(other, `document.querySelectorAll('#case-list .case-card').length === ${CASE_COUNT + 1}`, `${label} second tab delete sync`);
        expect(await evaluate(other, `document.querySelector('#mobile-case-select').options.length`) === CASE_COUNT + 1, 'the second tab switcher is stale');
      } finally {
        other.close();
      }
    }
    await run(`localStorage.removeItem('redpen.progress.v1'); localStorage.removeItem('redpen.custom-cases.v1');`);
  } catch (error) {
    failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    cdp.close();
  }
  return failures;
}

const GROUPS = {
  // Each group owns a browser profile and an origin, so its stored evidence never meets another's.
  http: async ({ chrome, server, screenshotDir, allErrors, measurements }) => {
    const httpUrl = new URL('index.html', server.url).toString();
    allErrors.push(...await verifyViewport({
      chrome,
      url: httpUrl,
      label: 'desktop-http',
      viewport: { width: 1440, height: 900 },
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
        if (layoutCheck.firstFold) await capture(cdp, path.join(screenshotDir, 'smoke-desktop.png'));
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
  },
  file: async ({ chrome, screenshotDir, allErrors }) => {
    const fileUrl = pathToFileURL(path.join(ROOT, 'index.html')).href;
    allErrors.push(...await verifyViewport({
      chrome,
      url: fileUrl,
      label: 'desktop-file',
      viewport: { width: 1440, height: 900 },
      screenshotPath: path.join(screenshotDir, 'desktop-file.png'),
      demo: false
    }));
    allErrors.push(...await verifyViewport({
      chrome,
      url: fileUrl,
      label: 'mobile-file',
      viewport: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
      screenshotPath: path.join(screenshotDir, 'mobile-file.png'),
      demo: false
    }));
  },
  teacher: async ({ chrome, server, screenshotDir, allErrors }) => {
    const httpUrl = new URL('index.html', server.url).toString();
    const fileUrl = pathToFileURL(path.join(ROOT, 'index.html')).href;
    const phone = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
    const shotsFor = (device) => ({ author: path.join(screenshotDir, `teacher-author-${device}.png`), cohort: path.join(screenshotDir, `teacher-class-${device}.png`) });
    for (const teacherCheck of [
      { label: 'teacher-desktop-http', url: httpUrl, viewport: { width: 1280, height: 800 }, shots: shotsFor('desktop'), peer: true },
      { label: 'teacher-mobile-http', url: httpUrl, viewport: phone, shots: shotsFor('mobile') },
      { label: 'teacher-desktop-file', url: fileUrl, viewport: { width: 1280, height: 800 } }
    ]) {
      allErrors.push(...await verifyTeacherTools({ chrome, ...teacherCheck }));
    }
  }
};

async function runGroup(name, shared) {
  const server = await startStaticServer(ROOT);
  let chrome = null;
  try {
    chrome = await launchChrome(1440, 900);
    await GROUPS[name]({ ...shared, chrome, server });
  } finally {
    if (chrome) await stopChrome(chrome.child, chrome.profileDir);
    await server.close();
  }
}

// The three groups run side by side. --only=teacher runs one of them while a change is in progress,
// and skips the checks that need every screenshot and the full assertion count.
async function main() {
  const screenshotDir = path.join(ROOT, 'verification');
  const only = process.argv.find(argument => argument.startsWith('--only='))?.slice(7);
  if (only && !GROUPS[only]) throw new Error(`Unknown group ${only}`);
  const allErrors = [];
  const measurements = {};
  check(allErrors, inventory.cases === 10 && inventory.segments === 68 && inventory.faults === 27, 'Case inventory changed');
  const names = only ? [only] : Object.keys(GROUPS);
  const outcomes = await Promise.allSettled(names.map(name => runGroup(name, { screenshotDir, allErrors, measurements })));
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'rejected') allErrors.push(`${names[index]}: ${outcome.reason?.message || outcome.reason}`);
  });
  if (!only) {
    for (const device of ['desktop', 'mobile']) {
      for (const suffix of ['-initial', '-code', '']) {
        const pair = ['http', 'file'].map(protocol => `${device}-${protocol}${suffix}.png`);
        const [http, file] = await Promise.all(pair.map(name => fs.readFile(path.join(screenshotDir, name))));
        check(allErrors, pair.every(name => captures.has(name)) && http.equals(file), 'Screenshot parity failed ' + pair.join(' vs '));
      }
    }
    for (const name of await fs.readdir(screenshotDir)) {
      if (name.endsWith('.png') && !captures.has(name)) allErrors.push('Stale screenshot ' + name);
    }
  }

  for (const name of only ? [] : ['README.md', 'DEVPOST_SUBMISSION_PACK.md']) {
    const copy = await fs.readFile(path.join(ROOT, name), 'utf8');
    if (!copy.includes(`${assertions} browser assertions`)) allErrors.push(name + ' has a stale browser assertion count');
  }
  const report = {
    ok: allErrors.length === 0,
    groups: names,
    errors: allErrors,
    checked: ['desktop-http', 'audit-desktop-http', 'laptop-http', 'tablet-http', 'small-tablet-http', 'mobile-http', 'desktop-file', 'mobile-file', 'teacher-desktop-http', 'teacher-mobile-http', 'teacher-desktop-file'],
    assertions,
    inventory,
    contrast,
    layoutProbes,
    screenshots: Object.fromEntries(captures),
    measurements
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
