import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REDPEN_CASES, caseSwitcherLabel, getFaultySegments } from '../src/cases.js';

const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

// The mobile case switcher and the grader form Escape handler are browser UI that cannot be
// imported into Node, so these tests pin the safe label helper directly and pin the wiring by
// reading the authored sources. Live behavior is proven by the browser suite.

test('case switcher labels follow the safe position, title, and subject format', () => {
  REDPEN_CASES.forEach((caseData, index) => {
    const label = caseSwitcherLabel(caseData, index, REDPEN_CASES.length);
    assert.equal(label, `Case ${index + 1} of ${REDPEN_CASES.length}: ${caseData.title} · ${caseData.subject}`);
  });
});

test('case switcher labels never leak a seeded fault count, type, or correction', () => {
  for (const [index, caseData] of REDPEN_CASES.entries()) {
    const label = caseSwitcherLabel(caseData, index, REDPEN_CASES.length);
    for (const segment of getFaultySegments(caseData)) {
      assert.ok(!label.includes(segment.fault.type), `${caseData.id} label leaked a fault type`);
      assert.ok(!label.includes(segment.fault.explanation), `${caseData.id} label leaked an explanation`);
      assert.ok(!label.includes(segment.fault.correction), `${caseData.id} label leaked a correction`);
    }
    // The only digits allowed are the case position and the case total, never a fault total.
    const digits = label.match(/\d+/g) || [];
    assert.deepEqual(digits, [String(index + 1), String(REDPEN_CASES.length)], `${caseData.id} label carried unexpected digits`);
  }
});

test('case switcher labels stay distinct and stable across the whole case bank', () => {
  const labels = REDPEN_CASES.map((caseData, index) => caseSwitcherLabel(caseData, index, REDPEN_CASES.length));
  assert.equal(new Set(labels).size, REDPEN_CASES.length, 'two cases share one switcher label');
  REDPEN_CASES.forEach((caseData, index) => {
    assert.equal(caseSwitcherLabel(caseData, index, REDPEN_CASES.length), labels[index], 'a label changed between calls');
  });
});

test('index.html wires an explicit label to the mobile case select at the top of the workspace', () => {
  assert.ok(/<label[^>]*for="mobile-case-select"/.test(HTML), 'mobile case select has no explicit label');
  assert.ok(/<select[^>]*id="mobile-case-select"/.test(HTML), 'mobile case select is missing');
  const workspaceAt = HTML.indexOf('<main class="workspace"');
  const barAt = HTML.indexOf('mobile-case-bar');
  const sheetAt = HTML.indexOf('<section class="case-workspace"');
  assert.ok(workspaceAt !== -1, 'workspace landmark is missing');
  assert.ok(barAt > workspaceAt && barAt < sheetAt, 'mobile case bar is not above the worksheet inside the workspace');
});

test('app.js builds the mobile select from safe labels and routes it through selectCase', () => {
  assert.ok(/caseSwitcherLabel\(caseData, index, CASES\.length\)/.test(APP), 'mobile select options are not built from the safe label helper');
  assert.ok(/mobileCaseSelect\.addEventListener\('change'/.test(APP), 'mobile select has no change listener');
  assert.ok(/selectCase\(dom\.mobileCaseSelect\.value\)/.test(APP), 'mobile select does not route through selectCase');
  assert.ok(/dom\.mobileCaseSelect\.value = state\.activeCaseId/.test(APP), 'mobile select is not synced back from the active case');
});

test('app.js clears the selection on Escape inside the grader form and restores step focus', () => {
  assert.ok(/form\.addEventListener\('keydown'/.test(APP), 'grader form has no keydown handler');
  assert.ok(/event\.key !== 'Escape'/.test(APP), 'grader form keydown handler does not watch for Escape');
  assert.ok(/focusStep\(segment\.id\)/.test(APP), 'clearing the selection does not return focus to the step button');
});

test('styles.css keeps the mobile case bar hidden on desktop and shows it under 900px', () => {
  assert.ok(/\.mobile-case-bar \{\s*display: none;/.test(CSS), 'mobile case bar is not hidden by default');
  assert.ok(/@media screen and \(max-width: 900px\)[\s\S]*?\.mobile-case-bar \{\s*display: flex;/.test(CSS), 'mobile case bar is not shown under the 900px media query');
});
