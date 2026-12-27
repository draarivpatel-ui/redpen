import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { REDPEN_CASES } from '../src/cases.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];

function fail(message) {
  failures.push(message);
}

function read(relative) {
  return readFileSync(join(ROOT, relative), 'utf8');
}

function walk(relative, predicate = () => true) {
  const start = join(ROOT, relative);
  if (!existsSync(start)) return [];
  const output = [];
  const visit = (path) => {
    const stat = statSync(path);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path)) {
        if (['.git', 'node_modules', 'verification'].includes(entry)) continue;
        visit(join(path, entry));
      }
      return;
    }
    if (predicate(path)) output.push(path);
  };
  visit(start);
  return output;
}

function stripQueryAndHash(reference) {
  return reference.split('#')[0].split('?')[0];
}

function isLocalReference(reference) {
  return reference && !/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(reference) && !reference.startsWith('data:') && !reference.startsWith('mailto:');
}

const authoredFiles = [
  'index.html',
  'styles.css',
  'sw.js',
  'manifest.webmanifest',
  'PRODUCT.md',
  ...walk('src', (path) => path.endsWith('.js')).map((path) => path.slice(ROOT.length + 1)),
  ...walk('scripts', (path) => path.endsWith('.mjs')).map((path) => path.slice(ROOT.length + 1)),
  ...walk('tests', (path) => path.endsWith('.mjs')).map((path) => path.slice(ROOT.length + 1)),
  ...walk('.', (path) => path.endsWith('.md') && !path.includes(`${join(ROOT, 'assets', 'fonts')}`) && !path.includes(`${join(ROOT, '.git')}`)).map((path) => path.slice(ROOT.length + 1))
];
for (const relative of new Set(authoredFiles)) {
  if (!existsSync(join(ROOT, relative))) continue;
  const text = read(relative);
  if (/[\u2013\u2014]/.test(text)) fail(`${relative} contains an em dash or en dash`);
}

// Public documents describe the product. They carry no build notes, and the test count they state
// is the number of tests in the suite.
const testCount = walk('tests', (path) => path.endsWith('.test.mjs'))
  .reduce((sum, path) => sum + (readFileSync(path, 'utf8').match(/^test\(/gm) || []).length, 0);
for (const relative of ['README.md', 'PRODUCT.md', 'DEVPOST_SUBMISSION_PACK.md']) {
  const text = read(relative);
  if (/\bsub-?agent|\bdelegated\b|scout brief|presses submit|do not submit|\/Users\//i.test(text)) fail(`${relative} contains internal build or submission notes`);
  const stated = text.match(/\b(\d+) tests\b/);
  if (relative !== 'PRODUCT.md' && !stated) fail(`${relative} does not state the test count`);
  if (stated && Number(stated[1]) !== testCount) fail(`${relative} states ${stated[1]} tests but the suite has ${testCount}`);
}

const runtimeFiles = [
  'index.html',
  'styles.css',
  'sw.js',
  'manifest.webmanifest',
  ...walk('src', (path) => path.endsWith('.js')).map((path) => path.slice(ROOT.length + 1))
];
for (const relative of runtimeFiles) {
  const text = read(relative);
  const urls = text.match(/https?:\/\/[^\s"'<>)]+/gi) || [];
  const disallowed = urls.filter((url) => url !== 'http://www.w3.org/2000/svg');
  if (disallowed.length) fail(`${relative} contains external runtime URLs: ${disallowed.join(', ')}`);
  if (/google-analytics|googletagmanager|segment\.io|mixpanel|hotjar|cdn\./i.test(text)) fail(`${relative} appears to reference analytics or a CDN`);
}

const html = read('index.html');
if (/class="[^"]*(?:eyebrow|kicker|tagline|case-meta)/i.test(html) || /<\/h[1-3]>\s*<p class="(?:helper|subtitle)/i.test(html)) {
  fail('Keep headings free of kickers and helper copy');
}
if (!/^<!DOCTYPE html>/i.test(html.trim())) fail('index.html must start with a doctype');
if (!/<html[^>]+lang="en"/.test(html)) fail('index.html is missing lang="en"');
if (!/<meta name="viewport"/.test(html)) fail('index.html is missing a viewport meta');
if (!/class="skip-link" href="#main"/.test(html)) fail('index.html is missing the main skip link');
if (!/<main[\s>]/.test(html)) fail('index.html is missing a main landmark');
if (!/<header[\s>]/.test(html) || !/<footer[\s>]/.test(html)) fail('index.html is missing header or footer landmarks');
if (/<[^>]+\son[a-z]+\s*=/i.test(html)) fail('index.html uses inline event handlers');
if (!/http-equiv="Content-Security-Policy"[^>]+script-src 'self'/.test(html)) fail('index.html is missing the strict script content security policy');
for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
  if (!/\ssrc\s*=/.test(match[1])) fail('index.html uses an inline script');
}
const staticIds = Array.from(html.matchAll(/\sid="([^"]+)"/g), (match) => match[1]);
const duplicateIds = staticIds.filter((id, index) => staticIds.indexOf(id) !== index);
if (duplicateIds.length) fail(`index.html has duplicate static ids: ${[...new Set(duplicateIds)].join(', ')}`);
for (const match of html.matchAll(/<div\b[^>]*>/gi)) {
  if (/\baria-label=/.test(match[0]) && !/\brole=/.test(match[0])) fail(`index.html puts aria-label on a div without a role: ${match[0]}`);
}

for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
  const reference = match[1];
  if (!isLocalReference(reference) || reference.startsWith('#')) continue;
  const file = stripQueryAndHash(reference).replace(/^\.\//, '');
  if (!existsSync(join(ROOT, file))) fail(`index.html references missing local file ${reference}`);
}

const css = read('styles.css');
for (const match of css.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)) {
  const reference = match[1];
  if (!isLocalReference(reference)) fail(`styles.css uses nonlocal URL ${reference}`);
  const file = stripQueryAndHash(reference).replace(/^\.\//, '');
  if (!existsSync(join(ROOT, file))) fail(`styles.css references missing local file ${reference}`);
}
if (!/prefers-reduced-motion:\s*reduce/.test(css)) fail('styles.css is missing reduced-motion handling');
if (!/@media (?:screen and )?\(max-width: 640px\)/.test(css)) fail('styles.css is missing a small-screen media query');
if (!/:focus-visible/.test(css)) fail('styles.css is missing visible focus styling');

const sw = read('sw.js');
const assetVersion = (html.match(/styles\.css\?v=([a-z0-9-]+)/i) || [])[1];
if (!assetVersion) fail('index.html is missing a versioned stylesheet reference');
if (assetVersion && !sw.includes(`redpen-offline-${assetVersion}`)) fail('sw.js cache version does not match the versioned runtime assets');
if (assetVersion && !read('src/boot.js').includes(`src/app.js?v=${assetVersion}`)) fail('src/boot.js app version does not match the stylesheet version');
if (assetVersion && !html.includes(`src/boot.js?v=${assetVersion}`)) fail('index.html bootstrap version does not match the stylesheet version');
if (!sw.includes("cache: 'reload'")) fail('sw.js is missing the required cache reload fetch mode');
if (!/const NETWORK_TIMEOUT_MS = \d+;/.test(sw) || !/setTimeout\([\s\S]*?NETWORK_TIMEOUT_MS\)/.test(sw)) fail('sw.js is missing the bounded origin wait');
if (!/self\.addEventListener\('install'/.test(sw) || !/self\.addEventListener\('fetch'/.test(sw)) fail('sw.js is missing install or fetch handlers');
const cacheNames = sw.match(/redpen-offline-\d[a-z0-9-]*/g) || [];
if (cacheNames.length !== 1 || cacheNames[0] !== `redpen-offline-${assetVersion}`) fail(`sw.js must name exactly one cache version, found ${cacheNames.join(', ')}`);
if (!sw.includes("key.startsWith('redpen-offline-') && key !== REDPEN_CACHE")) fail('sw.js must clean up only older Redpen caches');
if (!/addEventListener\('activate', \(event\) => \{\s*event\.waitUntil\(/.test(sw)) fail('sw.js activate must call waitUntil synchronously');
if (!sw.includes("url.search = '';")) fail('sw.js must ignore the version query in its cache key');
for (const relative of runtimeFiles.filter((file) => file.startsWith('src/'))) {
  if (!sw.includes(`'./${relative}'`)) fail(`sw.js does not precache ${relative}`);
}
for (const match of sw.matchAll(/'(\.\/[^']+)'/g)) {
  const file = match[1].replace(/^\.\//, '');
  if (file === '') continue;
  if (!existsSync(join(ROOT, file))) fail(`sw.js precaches missing file ${match[1]}`);
}

const manifest = JSON.parse(read('manifest.webmanifest'));
for (const key of ['name', 'short_name', 'start_url', 'scope', 'display', 'background_color', 'theme_color']) {
  if (!manifest[key]) fail(`manifest.webmanifest is missing ${key}`);
}
if (!Array.isArray(manifest.icons) || manifest.icons.length < 2) fail('manifest.webmanifest needs at least two icons');
for (const icon of manifest.icons || []) {
  const file = stripQueryAndHash(icon.src || '').replace(/^\.\//, '');
  if (!existsSync(join(ROOT, file))) fail(`manifest icon is missing ${icon.src}`);
}

if (!existsSync(join(ROOT, '.nojekyll'))) fail('.nojekyll is missing');
if (!existsSync(join(ROOT, 'src', 'file-fallback.js'))) fail('src/file-fallback.js is missing');

for (const icon of ['assets/icons/icon-192.png', 'assets/icons/icon-512.png']) {
  const data = readFileSync(join(ROOT, icon));
  const pngMagic = data.length > 24 && data.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const ihdrLength = data.readUInt32BE(8);
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (!pngMagic || ihdrLength !== 13) fail(`${icon} is not a structurally valid PNG`);
  const expected = icon.includes('192') ? 192 : 512;
  if (width !== expected || height !== expected) fail(`${icon} has dimensions ${width}x${height}, expected ${expected}x${expected}`);
}

const brand = read('assets/brand.svg');
if (!brand.includes('<svg') || !brand.includes('</svg>')) fail('assets/brand.svg is not complete SVG markup');

const jsFiles = [
  ...walk('src', (path) => path.endsWith('.js')),
  ...walk('scripts', (path) => path.endsWith('.mjs')),
  ...walk('tests', (path) => path.endsWith('.mjs')),
  join(ROOT, 'sw.js')
];
const segments = REDPEN_CASES.flatMap((item) => item.segments);
for (const file of ['README.md', 'DEVPOST_SUBMISSION_PACK.md']) {
  const copy = read(file);
  for (const fact of [
    `${REDPEN_CASES.length} practice cases`, `${segments.length} segments`,
    `${segments.filter((step) => step.fault).length} seeded faults`,
    `${jsFiles.length} JavaScript files`, `${runtimeFiles.length} runtime files`, 'https://aariv.xyz/redpen/'
  ]) {
    if (!copy.includes(fact)) fail(`${file} is missing ${fact}`);
  }
}
for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    fail(`JavaScript syntax check failed for ${file.slice(ROOT.length + 1)}: ${String(error.stderr || error.message)}`);
  }
}

if (failures.length) {
  console.error('Redpen static check failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log(`Redpen static check passed (${jsFiles.length} JavaScript files, ${runtimeFiles.length} runtime files).`);
