import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const FALLBACK = readFileSync(new URL('../src/file-fallback.js', import.meta.url), 'utf8');
const VERIFY = readFileSync(new URL('../scripts/verify-browser.mjs', import.meta.url), 'utf8');

// P0 regression: the theme toggle must flip the live visible theme on the FIRST click from
// any starting state. The browser suite once failed 16 assertions because the test browser
// inherited the OS prefers-color-scheme: dark setting, so the initial theme was dark while
// the toggle test assumed light. These tests pin the click handler contract and simulate the
// flip logic against a mock DOM so the first-click behavior is proven without a browser.

function createMockDom(initialTheme) {
  const listeners = new Map();
  const documentElement = { dataset: { theme: initialTheme } };
  const themeToggle = {
    textContent: initialTheme === 'dark' ? 'Light theme' : 'Dark theme',
    attributes: { 'aria-label': `Switch to ${initialTheme === 'dark' ? 'light' : 'dark'} theme` },
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name] ?? null; },
    addEventListener(type, handler) { listeners.set(type, handler); },
    click() { const handler = listeners.get('click'); if (handler) handler(); }
  };
  const progress = { theme: null };
  let persisted = false;

  // Mirrors applyTheme in src/app.js: sets dataset.theme, records manual choices in
  // state.progress.theme, and updates the button label and aria-label to name the theme
  // the next click would switch to.
  function applyTheme(theme, manual = false) {
    const value = theme === 'dark' ? 'dark' : 'light';
    documentElement.dataset.theme = value;
    if (manual) progress.theme = value;
    const target = value === 'dark' ? 'Light theme' : 'Dark theme';
    themeToggle.textContent = target;
    themeToggle.setAttribute('aria-label', `Switch to ${target.toLowerCase()}`);
  }

  function persistProgress() { persisted = true; }

  // Mirrors the #theme-toggle click handler in src/app.js bindStaticControls.
  themeToggle.addEventListener('click', () => {
    const current = documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    applyTheme(current === 'dark' ? 'light' : 'dark', true);
    persistProgress();
  });

  return { documentElement, themeToggle, progress, applyTheme, isPersisted: () => persisted };
}

test('first click from light flips to dark and updates every piece of theme state', () => {
  const dom = createMockDom('light');
  dom.themeToggle.click();
  assert.equal(dom.documentElement.dataset.theme, 'dark', 'first click from light did not enter dark');
  assert.equal(dom.progress.theme, 'dark', 'manual choice was not recorded in state.progress.theme');
  assert.equal(dom.themeToggle.getAttribute('aria-label'), 'Switch to light theme', 'aria-label does not name the light theme as the next action');
  assert.equal(dom.themeToggle.textContent, 'Light theme', 'button text does not name the light theme');
  assert.ok(dom.isPersisted(), 'persistProgress was not called after the toggle');
});

test('first click from dark flips to light and updates every piece of theme state', () => {
  const dom = createMockDom('dark');
  dom.themeToggle.click();
  assert.equal(dom.documentElement.dataset.theme, 'light', 'first click from dark did not enter light');
  assert.equal(dom.progress.theme, 'light', 'manual choice was not recorded in state.progress.theme');
  assert.equal(dom.themeToggle.getAttribute('aria-label'), 'Switch to dark theme', 'aria-label does not name the dark theme as the next action');
  assert.equal(dom.themeToggle.textContent, 'Dark theme', 'button text does not name the dark theme');
  assert.ok(dom.isPersisted(), 'persistProgress was not called after the toggle');
});

test('second click returns to the original theme from either starting state', () => {
  for (const start of ['light', 'dark']) {
    const dom = createMockDom(start);
    dom.themeToggle.click();
    dom.themeToggle.click();
    assert.equal(dom.documentElement.dataset.theme, start, `two clicks from ${start} did not return to ${start}`);
  }
});

test('applyTheme with manual=false does not persist the theme into state.progress.theme', () => {
  const dom = createMockDom('light');
  dom.applyTheme('dark', false);
  assert.equal(dom.documentElement.dataset.theme, 'dark');
  assert.equal(dom.progress.theme, null, 'OS-driven theme change was persisted as a manual choice');
});

test('app.js click handler reads the live dataset.theme and flips it on the first click', () => {
  const handler = APP.slice(APP.indexOf("dom.themeToggle.addEventListener('click'"));
  assert.ok(/document\.documentElement\.dataset\.theme === 'dark'/.test(handler), 'click handler does not read the live dataset.theme');
  assert.ok(/applyTheme\(current === 'dark' \? 'light' : 'dark', true\)/.test(handler), 'click handler does not flip the theme with manual=true');
  assert.ok(/persistProgress\(\)/.test(handler), 'click handler does not persist after toggling');
});

test('app.js applyTheme sets dataset.theme, conditionally persists, and updates aria-label', () => {
  const body = APP.slice(APP.indexOf('function applyTheme'));
  assert.ok(/document\.documentElement\.dataset\.theme = value;/.test(body), 'applyTheme does not set dataset.theme');
  assert.ok(/if \(manual\) state\.progress\.theme = value;/.test(body), 'applyTheme does not gate persistence on the manual flag');
  assert.ok(/setAttribute\('aria-label'/.test(body), 'applyTheme does not update aria-label');
  assert.ok(/dom\.themeToggle\.textContent = target;/.test(body), 'applyTheme does not update the button text');
});

test('file-fallback.js carries the same theme toggle click handler as app.js', () => {
  assert.ok(/document\.documentElement\.dataset\.theme === 'dark' \? 'dark' : 'light'/.test(FALLBACK), 'fallback click handler does not read dataset.theme');
  assert.ok(/applyTheme\(current === 'dark' \? 'light' : 'dark', true\)/.test(FALLBACK), 'fallback click handler does not flip with manual=true');
});

test('verify-browser.mjs emulates prefers-color-scheme light so the toggle test is deterministic', () => {
  const calls = VERIFY.split('Emulation.setEmulatedMedia').slice(1);
  assert.ok(calls.length >= 3, `expected at least three setEmulatedMedia calls, got ${calls.length}`);
  for (const call of calls) {
    const snippet = call.slice(0, 200);
    assert.ok(
      snippet.includes("prefers-color-scheme"),
      `a setEmulatedMedia call does not pin prefers-color-scheme: ${snippet.slice(0, 120)}`
    );
  }
});

test('verify-browser.mjs checkContrast restores the full theme button state after probing', () => {
  const body = VERIFY.slice(VERIFY.indexOf('async function checkContrast'));
  assert.ok(/aria-label/.test(body), 'checkContrast does not save the button aria-label');
  assert.ok(/textContent/.test(body), 'checkContrast does not save the button textContent');
  assert.ok(/saved\.theme/.test(body), 'checkContrast does not restore dataset.theme from the saved state');
});
