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

test('case switcher labels follow the safe position and title format with no subject suffix', () => {
  REDPEN_CASES.forEach((caseData, index) => {
    const label = caseSwitcherLabel(caseData, index, REDPEN_CASES.length);
    assert.equal(label, `Case ${index + 1} of ${REDPEN_CASES.length}: ${caseData.title}`);
    // Regression: the subject is dropped so a 390px phone never truncates the label mid-word.
    assert.ok(!label.includes(caseData.subject), `${caseData.id} label still carries the subject`);
    assert.ok(!label.includes('·'), `${caseData.id} label still carries a separator`);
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

test('app.js follows the OS color scheme live until the student picks a theme manually', () => {
  assert.ok(/function watchSystemTheme\(\)/.test(APP), 'watchSystemTheme is missing');
  assert.ok(/matchMedia\('\(prefers-color-scheme: dark\)'\)/.test(APP), 'the dark scheme query is missing');
  assert.ok(/typeof window\.matchMedia !== 'function'/.test(APP), 'there is no guard for engines without matchMedia');
  assert.ok(/typeof query\.addEventListener === 'function'/.test(APP), 'there is no guard for engines without addEventListener on MediaQueryList');
  assert.ok(/query\.addEventListener\('change', onChange\)/.test(APP), 'the change listener is not subscribed');
  assert.ok(/if \(state\.progress\.theme\) return;/.test(APP), 'the listener does not defer to a manually chosen theme');
  assert.ok(/function applyTheme\(theme, manual = false\)/.test(APP), 'applyTheme does not distinguish manual choices');
  assert.ok(/if \(manual\) state\.progress\.theme = value;/.test(APP), 'applyTheme persists the theme even when it was not chosen manually');
  assert.ok(/watchSystemTheme\(\);/.test(APP), 'watchSystemTheme is never called during initialize');
});

test('app.js clears any pending announce timer before scheduling a new one', () => {
  assert.ok(/let announceTimer = null;/.test(APP), 'announceTimer is not declared');
  assert.ok(/if \(announceTimer !== null\) window\.clearTimeout\(announceTimer\);/.test(APP), 'a pending announce timer is not cleared before a new one is scheduled');
  assert.ok(/announceTimer = window\.setTimeout\(\(\) => \{\s*announceTimer = null;/.test(APP), 'the announce timer id is not stored and reset');
});

test('index.html wraps the export buttons in a details dropdown that stays open on desktop', () => {
  assert.ok(/<details class="export-menu" id="export-menu" open>/.test(HTML), 'the export menu is not a details element shipped open');
  assert.ok(/<summary class="button ghost-action export-summary">Export<\/summary>/.test(HTML), 'the export menu summary is missing');
  for (const id of ['export-json', 'export-csv', 'export-markdown']) {
    assert.ok(new RegExp(`id="${id}"`).test(HTML), `the ${id} button id changed`);
  }
  assert.ok(/function syncExportMenu\(\)/.test(APP), 'syncExportMenu is missing');
  assert.ok(/matchMedia\('\(min-width: 641px\)'\)/.test(APP), 'the desktop breakpoint query is missing');
  assert.ok(/dom\.exportMenu\.setAttribute\('open', ''\)/.test(APP), 'the menu is not opened on desktop');
  assert.ok(/dom\.exportMenu\.removeAttribute\('open'\)/.test(APP), 'the menu is not closed on mobile');
});

test('source packet details ship open by default and print styles never hide them', () => {
  assert.ok(/<details class="source-details" open>/.test(HTML), 'source details is not shipped open');
  // The print hide list must not contain .source-details:not([open]).
  const printBlock = CSS.slice(CSS.indexOf('@media print'));
  assert.ok(!/\.source-details:not\(\[open\]\)/.test(printBlock), 'print styles still hide closed source details');
  // beforeprint forces source details open and afterprint restores state.
  assert.ok(/addEventListener\('beforeprint'/.test(APP), 'beforeprint handler is missing');
  assert.ok(/addEventListener\('afterprint'/.test(APP), 'afterprint handler is missing');
});

test('civic case source packet includes the fourteen falls detail', () => {
  const civic = REDPEN_CASES.find((item) => item.id === 'writing-crossing-passage-audit');
  assert.ok(civic, 'civic case is missing');
  const packetText = civic.sourcePacket.join(' ');
  assert.ok(packetText.includes('fourteen falls'), 'source packet is missing the fourteen falls detail');
});

test('app.js requires explicit confidence interaction before submitting a grade', () => {
  assert.ok(/confidence\.min = '50'/.test(APP), 'confidence slider minimum is not 50');
  assert.ok(/confidence\.max = '100'/.test(APP), 'confidence slider maximum is not 100');
  assert.ok(/state\.confidenceTouched/.test(APP), 'confidence touched state is not tracked');
  assert.ok(/!state\.confidenceTouched/.test(APP), 'submit does not check whether confidence was chosen');
  assert.ok(/confidence-guidance/.test(APP), 'confidence guidance element is missing');
});

test('app.js always asks for confirmation before finishing a case', () => {
  // requestFinishCase must not call finishActiveCase directly; it always shows the prompt.
  const requestBody = APP.slice(APP.indexOf('function requestFinishCase'));
  const directFinish = /if \(!finishNeedsConfirmation[\s\S]{0,80}?finishActiveCase\(\);[\s\S]{0,80}?return;/.test(requestBody);
  assert.ok(!directFinish, 'requestFinishCase still bypasses confirmation when marks exist');
});
