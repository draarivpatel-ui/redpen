import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const FALLBACK = readFileSync(new URL('../src/file-fallback.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

// Keyboard shortcuts must never fire while the user is typing in a field or while a modal
// dialog owns the screen. These tests pin the gating contract in app.js and the presence of
// the shortcuts dialog in index.html.

test('index.html carries an accessible shortcuts dialog with a labelled close button', () => {
  assert.ok(/<dialog[^>]*id="shortcuts-dialog"/.test(HTML), 'shortcuts dialog is missing');
  assert.ok(/aria-labelledby="shortcuts-heading"/.test(HTML), 'shortcuts dialog is missing aria-labelledby');
  assert.ok(/id="shortcuts-heading"/.test(HTML), 'shortcuts heading is missing');
  const close = HTML.match(/<button[^>]*data-close-panel[^>]*>Close<\/button>/);
  assert.ok(close, 'shortcuts dialog is missing a close button');
});

test('index.html shortcuts dialog lists J, K, 1-6, Alt+1-6, and ?', () => {
  const dialog = HTML.slice(HTML.indexOf('id="shortcuts-dialog"'));
  assert.ok(/<kbd>J<\/kbd>/.test(dialog), 'J shortcut is not documented');
  assert.ok(/<kbd>K<\/kbd>/.test(dialog), 'K shortcut is not documented');
  assert.ok(/<kbd>1<\/kbd>/.test(dialog), '1-6 shortcut is not documented');
  assert.ok(/<kbd>\?<\/kbd>/.test(dialog), '? shortcut is not documented');
  assert.ok(/Alt<\/kbd>/.test(dialog), 'Alt+digit shortcut is not documented');
});

test('app.js gates all shortcuts behind an editable-target check', () => {
  const handler = APP.slice(APP.indexOf("document.addEventListener('keydown'"));
  assert.ok(/isEditableTarget\(event\.target\)/.test(handler), 'keydown handler does not call isEditableTarget');
  assert.ok(/function isEditableTarget/.test(APP), 'isEditableTarget helper is missing');
  const helper = APP.slice(APP.indexOf('function isEditableTarget'));
  assert.ok(/textarea/.test(helper), 'isEditableTarget does not cover textarea');
  assert.ok(/select/.test(helper), 'isEditableTarget does not cover select');
  assert.ok(/contenteditable/.test(helper), 'isEditableTarget does not cover contenteditable');
  assert.ok(/input\[type="text"\]/.test(helper), 'isEditableTarget does not cover text inputs');
  assert.ok(/input\[type="range"\]/.test(helper), 'isEditableTarget does not cover range sliders');
});

test('app.js gates all shortcuts behind a dialog-open check', () => {
  const handler = APP.slice(APP.indexOf("document.addEventListener('keydown'"));
  assert.ok(/anyDialogOpen\(\)/.test(handler), 'keydown handler does not call anyDialogOpen');
  assert.ok(/function anyDialogOpen/.test(APP), 'anyDialogOpen helper is missing');
  assert.ok(/dialog\[open\]/.test(APP), 'anyDialogOpen does not check for open dialogs');
});

test('app.js handles J and K for next and previous segment', () => {
  const handler = APP.slice(APP.indexOf("document.addEventListener('keydown'"));
  assert.ok(/event\.key === 'j' \|\| event\.key === 'J'/.test(handler), 'J key is not handled');
  assert.ok(/event\.key === 'k' \|\| event\.key === 'K'/.test(handler), 'K key is not handled');
  assert.ok(/stepSegment\(1\)/.test(handler), 'J does not step forward');
  assert.ok(/stepSegment\(-1\)/.test(handler), 'K does not step backward');
});

test('app.js stepSegment clamps to the first and last segment', () => {
  const fn = APP.slice(APP.indexOf('function stepSegment'));
  assert.ok(/Math\.max\(0, Math\.min\(/.test(fn), 'stepSegment does not clamp the index');
  assert.ok(/selectSegment\(nextSegment\.id\)/.test(fn), 'stepSegment does not select the next segment');
});

test('app.js handles plain digit 1-6 for error type selection', () => {
  const handler = APP.slice(APP.indexOf("document.addEventListener('keydown'"));
  assert.ok(/Digit\|Numpad\)\(\[1-6\]\)/.test(handler), 'plain 1-6 digit handler is missing');
  assert.ok(/selectErrorTypeByIndex/.test(handler), 'digit handler does not call selectErrorTypeByIndex');
});

test('app.js keeps the Alt+digit handler for error type selection', () => {
  const handler = APP.slice(APP.indexOf("document.addEventListener('keydown'"));
  assert.ok(/event\.altKey && !event\.ctrlKey && !event\.metaKey/.test(handler), 'Alt+digit guard is missing');
  assert.ok(/Digit\|Numpad\)\(\[1-9\]\)/.test(handler), 'Alt+digit pattern is missing');
});

test('app.js handles ? to toggle the shortcuts dialog', () => {
  const handler = APP.slice(APP.indexOf("document.addEventListener('keydown'"));
  assert.ok(/event\.key === '\?'/.test(handler), '? key is not handled');
  assert.ok(/toggleShortcutsDialog\(\)/.test(handler), '? does not call toggleShortcutsDialog');
});

test('app.js toggleShortcutsDialog uses showModal and close', () => {
  const fn = APP.slice(APP.indexOf('function toggleShortcutsDialog'));
  assert.ok(/dialog\.showModal\(\)/.test(fn), 'toggleShortcutsDialog does not call showModal');
  assert.ok(/dialog\.close\(\)/.test(fn), 'toggleShortcutsDialog does not call close');
});

test('app.js does not fire J, K, digits, or ? when the shortcuts dialog is already open', () => {
  const handler = APP.slice(APP.indexOf("document.addEventListener('keydown'"));
  const shortcutGuard = handler.indexOf('if (shortcutsOpen) return;');
  const jHandler = handler.indexOf("event.key === 'j'");
  assert.ok(shortcutGuard !== -1, 'shortcutsOpen guard is missing');
  assert.ok(jHandler > shortcutGuard, 'J handler appears before the shortcutsOpen guard');
});

test('app.js does not fire ? when a different dialog is open', () => {
  const handler = APP.slice(APP.indexOf("document.addEventListener('keydown'"));
  const questionMark = handler.indexOf("event.key === '?'");
  const dialogGuard = handler.indexOf('if (anyDialogOpen() && !shortcutsOpen) return;');
  assert.ok(dialogGuard !== -1, 'dialog guard for ? is missing');
  assert.ok(questionMark < dialogGuard, '? check appears after the dialog guard');
});

test('app.js selectErrorTypeByIndex returns false when the grader form is absent', () => {
  const fn = APP.slice(APP.indexOf('function selectErrorTypeByIndex'));
  assert.ok(/if \(!input\) return false;/.test(fn), 'selectErrorTypeByIndex does not guard against missing input');
  assert.ok(/return true;/.test(fn), 'selectErrorTypeByIndex does not return true on success');
});

test('app.js binds the shortcuts dialog close button', () => {
  const bind = APP.slice(APP.indexOf('function bindStaticControls'));
  assert.ok(/dom\.shortcutsDialog/.test(bind), 'bindStaticControls does not reference shortcutsDialog');
  assert.ok(/data-close-panel/.test(bind), 'bindStaticControls does not bind data-close-panel buttons');
});

test('app.js registers shortcuts-dialog in the dom cache', () => {
  const init = APP.slice(APP.indexOf('function initialize'));
  assert.ok(/'shortcuts-dialog'/.test(init), 'shortcuts-dialog is not in the dom id list');
});

test('file-fallback.js carries the same keyboard shortcut gating as app.js', () => {
  assert.ok(/isEditableTarget/.test(FALLBACK), 'fallback is missing isEditableTarget');
  assert.ok(/anyDialogOpen/.test(FALLBACK), 'fallback is missing anyDialogOpen');
  assert.ok(/stepSegment/.test(FALLBACK), 'fallback is missing stepSegment');
  assert.ok(/toggleShortcutsDialog/.test(FALLBACK), 'fallback is missing toggleShortcutsDialog');
});

test('the shortcuts dialog close button meets the 44px touch target minimum', () => {
  const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const rule = CSS.match(/\.shortcuts-close\s*\{[^}]*\}/);
  assert.ok(rule, 'shortcuts-close CSS rule is missing');
  assert.ok(/min-width:\s*44px/.test(rule[0]), 'shortcuts-close is missing min-width: 44px');
  assert.ok(/min-height:\s*44px/.test(rule[0]), 'shortcuts-close is missing min-height: 44px');
});
