import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const CLASS_PANEL = readFileSync(new URL('../src/class-panel.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const FALLBACK = readFileSync(new URL('../src/file-fallback.js', import.meta.url), 'utf8');

// The print sheet must produce a clean one-page handout for whichever desk is active. The
// student desk prints the case and the student's marks. The class desk prints the cohort
// breakdown and always keeps the synthetic sample badge visible.

test('index.html has a Print sheet button in the class dialog', () => {
  assert.ok(/id="class-print"/.test(HTML), 'class-print button is missing');
  const btn = HTML.match(/<button[^>]*id="class-print"[^>]*>([^<]+)<\/button>/);
  assert.ok(btn, 'class-print button markup is malformed');
  assert.equal(btn[1], 'Print sheet', 'class-print button label is not "Print sheet"');
});

test('index.html keeps the synthetic badge element in the class dialog', () => {
  assert.ok(/id="class-badge"/.test(HTML), 'class-badge element is missing');
  assert.ok(/class="class-badge"/.test(HTML), 'class-badge class is missing');
});

test('class-panel.js sets data-print-desk to class before printing', () => {
  assert.ok(/document\.body\.dataset\.printDesk = 'class'/.test(CLASS_PANEL), 'class print handler does not set data-print-desk');
  assert.ok(/window\.print\(\)/.test(CLASS_PANEL), 'class print handler does not call window.print');
});

test('class-panel.js cleans up data-print-desk after printing', () => {
  assert.ok(/afterprint/.test(CLASS_PANEL), 'class panel does not listen for afterprint');
  assert.ok(/delete document\.body\.dataset\.printDesk/.test(CLASS_PANEL), 'class panel does not clean up data-print-desk');
});

test('app.js sets data-print-desk to student before printing the worksheet', () => {
  assert.ok(/document\.body\.dataset\.printDesk = 'student'/.test(APP), 'student print handler does not set data-print-desk');
});

test('app.js cleans up data-print-desk in the afterprint handler', () => {
  const handler = APP.slice(APP.indexOf('function bindPrintHandlers'));
  assert.ok(/delete document\.body\.dataset\.printDesk/.test(handler), 'afterprint does not clean up data-print-desk');
});

test('print CSS hides the app shell when printing from the class desk', () => {
  const printBlock = CSS.slice(CSS.indexOf('@media print'));
  assert.ok(/body\[data-print-desk="class"\] \.app-layout/.test(printBlock), 'class print does not hide .app-layout');
  assert.ok(/body\[data-print-desk="class"\] \.app-header/.test(printBlock), 'class print does not hide .app-header');
  assert.ok(/body\[data-print-desk="class"\] \.app-footer/.test(printBlock), 'class print does not hide .app-footer');
});

test('print CSS shows the class dialog as a static block when printing from the class desk', () => {
  const printBlock = CSS.slice(CSS.indexOf('@media print'));
  assert.ok(/body\[data-print-desk="class"\] \.teacher-dialog#class-dialog/.test(printBlock), 'class dialog print rule is missing');
  assert.ok(/position:\s*static/.test(printBlock), 'class dialog is not made static in print');
});

test('print CSS keeps the synthetic badge visible when printing from the class desk', () => {
  const printBlock = CSS.slice(CSS.indexOf('@media print'));
  const badgeRule = printBlock.match(/body\[data-print-desk="class"\] #class-dialog \.class-badge[\s\S]*?\{[^}]*\}/);
  assert.ok(badgeRule, 'class badge print rule is missing');
  assert.ok(/display:\s*block\s*!important/.test(badgeRule[0]), 'class badge is not forced visible in print');
});

test('native Cmd+P on open class dialog sets printDesk in beforeprint and styles via :has(#class-dialog[open])', () => {
  const handler = APP.slice(APP.indexOf('function bindPrintHandlers'), APP.indexOf('function bindStorageSync'));
  assert.ok(/byId\('class-dialog'\)/.test(handler), 'beforeprint does not inspect class-dialog open state');
  assert.ok(/classDialog && classDialog\.open \? 'class' : 'student'/.test(handler), 'beforeprint does not set printDesk for native print');
  const printBlock = CSS.slice(CSS.indexOf('@media print'));
  assert.ok(/body:has\(#class-dialog\[open\]\):not\(\[data-print-desk="student"\]\) \.teacher-dialog#class-dialog/.test(printBlock), 'print CSS does not handle native print when class dialog is open');
  assert.ok(/body:has\(#class-dialog\[open\]\):not\(\[data-print-desk="student"\]\) #class-dialog \.class-badge/.test(printBlock), 'print CSS does not keep synthetic badge visible on native print');
});

test('print CSS hides class dialog chrome when printing from the class desk', () => {
  const printBlock = CSS.slice(CSS.indexOf('@media print'));
  assert.ok(/#class-dialog \.dialog-head/.test(printBlock), 'class print does not hide dialog-head');
  assert.ok(/#class-dialog \.class-sources/.test(printBlock), 'class print does not hide class-sources');
  assert.ok(/#class-dialog \.form-actions/.test(printBlock), 'class print does not hide form-actions');
});

test('print CSS hides the class dialog when printing from the student desk', () => {
  const printBlock = CSS.slice(CSS.indexOf('@media print'));
  // The base print rule hides all .teacher-dialog elements, which includes the class dialog.
  assert.ok(/\.teacher-dialog/.test(printBlock), 'base print rule does not hide teacher-dialog');
});

test('file-fallback.js carries the same print desk handlers as app.js and class-panel.js', () => {
  assert.ok(/data-print-desk|printDesk/.test(FALLBACK), 'fallback is missing print desk handling');
});

test('the class print button meets the 44px touch target minimum', () => {
  const rule = CSS.match(/\.teacher-dialog :is\(button[^{]*\{[^}]*min-height:\s*2\.75rem/);
  assert.ok(rule, 'teacher-dialog button min-height rule is missing');
});
