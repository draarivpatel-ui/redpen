import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyProgress,
  normalizeAnnotationRecord,
  normalizeProgressRecord,
  serializeProgressRecord,
  parseProgressRecord,
  saveProgressToStorage,
  loadProgressFromStorage,
  createMemoryStorage,
  sanitizeStudentCode,
  REDPEN_STORAGE_KEY,
  REDPEN_PROGRESS_SCHEMA
} from '../src/storage.js';
import {
  escapeCsvCell,
  buildCsvReport,
  buildJsonReport,
  buildMarkdownReport,
  exportFileNames,
  typeNameForExport
} from '../src/exporters.js';
import { REDPEN_CASES } from '../src/cases.js';

function validAnnotation(overrides = {}) {
  return {
    id: 'test-annotation',
    caseId: 'algebra-quadratic-audit',
    segmentId: 'quad-03',
    type: 'sign-algebra',
    correction: 'The factorization needs corrected factors x - 2 and x - 3, and expanding them checks the repair.',
    confidence: 87,
    at: '2026-01-01T12:00:00.000Z',
    source: 'student',
    ...overrides
  };
}

test('createEmptyProgress uses the versioned local schema', () => {
  const progress = createEmptyProgress();
  assert.equal(progress.schema, REDPEN_PROGRESS_SCHEMA);
  assert.equal(progress.version, 1);
  assert.deepEqual(progress.annotations, []);
  assert.deepEqual(progress.completedCases, {});
});

test('normalizeAnnotationRecord accepts a valid annotation and freezes it', () => {
  const normalized = normalizeAnnotationRecord(validAnnotation(), REDPEN_CASES);
  assert.equal(normalized.caseId, 'algebra-quadratic-audit');
  assert.equal(normalized.confidence, 87);
  assert.equal(Object.isFrozen(normalized), true);
});

test('normalizeAnnotationRecord rejects invalid type, case, and segment references when cases are supplied', () => {
  assert.equal(normalizeAnnotationRecord(validAnnotation({ type: 'bad' }), REDPEN_CASES), null);
  assert.equal(normalizeAnnotationRecord(validAnnotation({ caseId: 'bad' }), REDPEN_CASES), null);
  assert.equal(normalizeAnnotationRecord(validAnnotation({ segmentId: 'bad' }), REDPEN_CASES), null);
});

test('normalizeAnnotationRecord clamps confidence to the 50-100 domain and truncates overlong correction text', () => {
  const normalized = normalizeAnnotationRecord(validAnnotation({ confidence: 240, correction: 'x'.repeat(4100) }));
  assert.equal(normalized.confidence, 100);
  assert.equal(normalized.correction.length, 4000);
});

test('normalizeAnnotationRecord enforces the 50 confidence floor on legacy or tampered values', () => {
  for (const value of [-100, -1, 0, 1, 25, 41, 49, 49.9]) {
    const normalized = normalizeAnnotationRecord(validAnnotation({ confidence: value }));
    assert.equal(normalized.confidence, 50, `confidence ${value} should clamp to 50`);
  }
  // Boundary and in-domain values pass through unchanged.
  assert.equal(normalizeAnnotationRecord(validAnnotation({ confidence: 50 })).confidence, 50);
  assert.equal(normalizeAnnotationRecord(validAnnotation({ confidence: 75 })).confidence, 75);
  assert.equal(normalizeAnnotationRecord(validAnnotation({ confidence: 100 })).confidence, 100);
  // Nonnumeric input falls back to the neutral 60. Number(null) is 0, which is finite,
  // so null clamps to the 50 floor rather than triggering the fallback.
  assert.equal(normalizeAnnotationRecord(validAnnotation({ confidence: 'abc' })).confidence, 60);
  assert.equal(normalizeAnnotationRecord(validAnnotation({ confidence: undefined })).confidence, 60);
  assert.equal(normalizeAnnotationRecord(validAnnotation({ confidence: null })).confidence, 50);
});

test('normalizeAnnotationRecord round-trips the 50 floor through storage', () => {
  const storage = createMemoryStorage();
  const tampered = validAnnotation({ confidence: 0 });
  const progress = normalizeProgressRecord({ annotations: [tampered] }, REDPEN_CASES);
  assert.equal(progress.annotations[0].confidence, 50);
  saveProgressToStorage(storage, progress);
  const loaded = loadProgressFromStorage(storage, REDPEN_CASES);
  assert.equal(loaded.annotations[0].confidence, 50);
});

test('normalizeAnnotationRecord repairs missing timestamps and sources deterministically', () => {
  const normalized = normalizeAnnotationRecord(validAnnotation({ at: 'not a date', source: 'other' }));
  assert.equal(normalized.at, '1970-01-01T00:00:00.000Z');
  assert.equal(normalized.source, 'student');
});

test('normalizeProgressRecord deduplicates annotations by case and segment with the last record winning', () => {
  const first = validAnnotation({ id: 'first', confidence: 50 });
  const second = validAnnotation({ id: 'second', confidence: 90 });
  const progress = normalizeProgressRecord({ annotations: [first, second] }, REDPEN_CASES);
  assert.equal(progress.annotations.length, 1);
  assert.equal(progress.annotations[0].id, 'second');
});

test('normalizeProgressRecord preserves valid theme, active case, completion, and demo count fields', () => {
  const progress = normalizeProgressRecord({
    theme: 'dark',
    activeCaseId: 'physics-projectile-audit',
    annotations: [],
    completedCases: { 'physics-projectile-audit': '2026-01-02T00:00:00Z', bad: '2026-01-02T00:00:00Z' },
    demoRuns: 2.8
  }, REDPEN_CASES);
  assert.equal(progress.theme, 'dark');
  assert.equal(progress.activeCaseId, 'physics-projectile-audit');
  assert.equal(progress.completedCases['physics-projectile-audit'], '2026-01-02T00:00:00.000Z');
  assert.equal(progress.completedCases.bad, undefined);
  assert.deepEqual(progress.completionOrder, ['physics-projectile-audit']);
  assert.equal(progress.demoRuns, 2);
});

test('normalizeProgressRecord maintains ordered completion history and backfills legacy records chronologically', () => {
  const ordered = normalizeProgressRecord({
    completedCases: {
      'physics-projectile-audit': '2026-01-02T00:00:00Z',
      'algebra-quadratic-audit': '2026-01-02T00:00:00Z'
    },
    completionOrder: ['physics-projectile-audit', 'missing-case', 'physics-projectile-audit', 'algebra-quadratic-audit']
  }, REDPEN_CASES);
  assert.deepEqual(ordered.completionOrder, ['physics-projectile-audit', 'algebra-quadratic-audit']);

  const legacy = normalizeProgressRecord({
    completedCases: {
      'physics-projectile-audit': '2026-01-04T00:00:00Z',
      'algebra-quadratic-audit': '2026-01-02T00:00:00Z'
    }
  }, REDPEN_CASES);
  assert.deepEqual(legacy.completionOrder, ['algebra-quadratic-audit', 'physics-projectile-audit']);
});

test('parseProgressRecord returns an empty record for corrupted JSON', () => {
  const progress = parseProgressRecord('{not json', REDPEN_CASES);
  assert.equal(progress.schema, REDPEN_PROGRESS_SCHEMA);
  assert.deepEqual(progress.annotations, []);
});

test('progress serializes and parses through a deterministic round trip', () => {
  const input = normalizeProgressRecord({
    theme: 'dark',
    activeCaseId: 'algebra-quadratic-audit',
    annotations: [validAnnotation()]
  }, REDPEN_CASES);
  const output = parseProgressRecord(serializeProgressRecord(input), REDPEN_CASES);
  assert.deepEqual(output, input);
});

test('save and load use the requested storage key', () => {
  const storage = createMemoryStorage();
  const progress = normalizeProgressRecord({ annotations: [validAnnotation()] }, REDPEN_CASES);
  saveProgressToStorage(storage, progress, 'custom-key');
  assert.ok(storage.getItem('custom-key'));
  assert.equal(loadProgressFromStorage(storage, REDPEN_CASES, 'custom-key').annotations.length, 1);
});

test('loadProgressFromStorage returns empty progress when storage throws', () => {
  const hostile = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); }
  };
  const progress = loadProgressFromStorage(hostile, REDPEN_CASES, REDPEN_STORAGE_KEY);
  assert.equal(progress.schema, REDPEN_PROGRESS_SCHEMA);
});

test('memory storage supports set, get, remove, clear, and dump operations', () => {
  const storage = createMemoryStorage({ a: '1' });
  assert.equal(storage.getItem('a'), '1');
  storage.setItem('b', 2);
  assert.equal(storage.getItem('b'), '2');
  storage.removeItem('a');
  assert.equal(storage.getItem('a'), null);
  assert.deepEqual(storage.dump(), { b: '2' });
  storage.clear();
  assert.deepEqual(storage.dump(), {});
});

test('escapeCsvCell prefixes spreadsheet formula-leading text', () => {
  assert.equal(escapeCsvCell('=cmd'), "'=cmd");
  assert.equal(escapeCsvCell('=SUM(1,2)'), '"\'=SUM(1,2)"');
  assert.equal(escapeCsvCell('+cmd'), "'+cmd");
  assert.equal(escapeCsvCell('-10'), "'-10");
  assert.equal(escapeCsvCell('@mention'), "'@mention");
  assert.equal(escapeCsvCell('\t=cmd'), "'\t=cmd");
});

test('escapeCsvCell quotes commas, quotes, and line breaks according to CSV rules', () => {
  assert.equal(escapeCsvCell('a,b'), '"a,b"');
  assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
  assert.equal(escapeCsvCell('one\ntwo'), '"one\ntwo"');
});

test('CSV export contains the promised header and annotation detail rows', () => {
  const csv = buildCsvReport(REDPEN_CASES, [validAnnotation()]);
  const lines = csv.trimEnd().split('\n');
  assert.equal(lines[0], 'record_type,case_id,case_title,subject,segment_id,segment_label,chosen_type,expected_type,detection,type_result,rubric_terms_matched,rubric_terms_listed,confidence,source,timestamp,correction');
  assert.equal(lines.length, 2);
  assert.match(lines[1], /algebra-quadratic-audit/);
  assert.match(lines[1], /,correct detection,correct type,2,2,87,/);
});

test('CSV export represents a completed zero-mark grading pass as case evidence', () => {
  const csv = buildCsvReport(REDPEN_CASES, [], { 'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z' });
  const lines = csv.trimEnd().split('\n');
  // Header + 1 completion row + 3 missed-fault rows (all 3 seeded faults were missed).
  assert.equal(lines.length, 5);
  assert.match(lines[1], /^case-completion,algebra-quadratic-audit/);
  assert.match(lines[1], /pass finished/);
  assert.match(lines[1], /score 0%, recall 0%, false alarms 0/);
  const missedRows = lines.filter((line) => line.startsWith('missed-fault,'));
  assert.equal(missedRows.length, 3);
  for (const row of missedRows) assert.match(row, /missed fault/);
});

test('CSV export marks a clean-segment annotation as a false alarm', () => {
  const csv = buildCsvReport(REDPEN_CASES, [validAnnotation({ segmentId: 'quad-02' })]);
  assert.match(csv, /false alarm/);
  assert.match(csv, /not applicable/);
});

test('CSV export protects correction text that starts with a spreadsheet formula', () => {
  const csv = buildCsvReport(REDPEN_CASES, [validAnnotation({ correction: '=HYPERLINK("bad")' })]);
  assert.match(csv, /'=HYPERLINK\(""bad""\)/);
});

test('JSON export parses back into the versioned report schema with summary counts', () => {
  const progress = normalizeProgressRecord({ annotations: [validAnnotation()] }, REDPEN_CASES);
  const report = JSON.parse(buildJsonReport(REDPEN_CASES, progress, '2026-01-03T00:00:00.000Z'));
  assert.equal(report.schema, 'redpen-report/v2');
  assert.equal(report.generatedAt, '2026-01-03T00:00:00.000Z');
  assert.equal(report.summary.attemptedCases, 1);
  assert.equal(report.annotations.length, 1);
  assert.equal(report.annotations[0].caseId, 'algebra-quadratic-audit');
});

test('JSON export includes completed zero-mark cases in case evidence', () => {
  const progress = normalizeProgressRecord({
    annotations: [],
    completedCases: { 'algebra-quadratic-audit': '2026-01-02T00:00:00Z' }
  }, REDPEN_CASES);
  const report = JSON.parse(buildJsonReport(REDPEN_CASES, progress));
  assert.equal(report.summary.attemptedCases, 1);
  assert.equal(report.summary.completedCases, 1);
  assert.equal(report.cases.length, 1);
  assert.equal(report.cases[0].caseId, 'algebra-quadratic-audit');
  assert.equal(report.cases[0].complete, true);
  assert.equal(report.cases[0].recall, 0);
});

test('JSON export includes blind spots for all six error types', () => {
  const progress = normalizeProgressRecord({ annotations: [validAnnotation()] }, REDPEN_CASES);
  const report = JSON.parse(buildJsonReport(REDPEN_CASES, progress));
  assert.equal(report.blindSpots.length, 6);
});

test('Markdown export includes calibration, blind spot, case, annotation, and AI use sections', () => {
  const progress = normalizeProgressRecord({ annotations: [validAnnotation()] }, REDPEN_CASES);
  const markdown = buildMarkdownReport(REDPEN_CASES, progress, '2026-01-03T00:00:00.000Z');
  for (const phrase of ['# Redpen local grading report', '## Calibration summary', '## Blind spots', '## Case results', '## Annotation detail', '## AI use note']) {
    assert.ok(markdown.includes(phrase), phrase);
  }
});

test('Markdown export marks a completed zero-mark pass as finished case evidence', () => {
  const progress = normalizeProgressRecord({
    annotations: [],
    completedCases: { 'algebra-quadratic-audit': '2026-01-02T00:00:00Z' }
  }, REDPEN_CASES);
  const markdown = buildMarkdownReport(REDPEN_CASES, progress);
  assert.match(markdown, /Quadratic answer audit/);
  assert.match(markdown, /Pass finished/);
  assert.match(markdown, /\| yes \|/);
});

test('Markdown export fences correction text so pasted markup cannot become report structure', () => {
  const correction = '# Injected heading\n<script>alert(1)</script>\n```\nmalicious close';
  const progress = normalizeProgressRecord({ annotations: [validAnnotation({ correction })] }, REDPEN_CASES);
  const markdown = buildMarkdownReport(REDPEN_CASES, progress, '2026-01-03T00:00:00.000Z');
  assert.ok(markdown.includes(`\`\`\`\`text\n${correction}\n\`\`\`\``), 'correction should be preserved inside a four-backtick fence');
});

test('Markdown export does not transmit or invent learner data when empty', () => {
  const markdown = buildMarkdownReport(REDPEN_CASES, createEmptyProgress(), '2026-01-03T00:00:00.000Z');
  assert.match(markdown, /No case evidence has been recorded yet/);
  assert.match(markdown, /No annotations are stored/);
});

test('export filenames are sanitized while preserving the requested report kinds', () => {
  assert.deepEqual(exportFileNames('2026-01-03'), {
    csv: 'redpen-report-2026-01-03.csv',
    json: 'redpen-report-2026-01-03.json',
    markdown: 'redpen-report-2026-01-03.md'
  });
  assert.equal(exportFileNames('bad stamp!/x').csv, 'redpen-report-bad-stamp-x.csv');
});

test('typeNameForExport resolves canonical and unknown type ids', () => {
  assert.equal(typeNameForExport('citation-hallucination'), 'Citation hallucination');
  assert.equal(typeNameForExport('unknown'), 'Unknown type');
});

test('no export presents the keyword search as a correctness score', () => {
  const progress = normalizeProgressRecord({ annotations: [validAnnotation()], completedCases: { 'algebra-quadratic-audit': '2026-01-02T00:00:00Z' } }, REDPEN_CASES);
  const json = buildJsonReport(REDPEN_CASES, progress);
  const markdown = buildMarkdownReport(REDPEN_CASES, progress);
  const csv = buildCsvReport(REDPEN_CASES, progress.annotations, progress.completedCases);
  for (const text of [json, markdown, csv]) assert.doesNotMatch(text, /correction[ _]?(?:score|mean|rubric)/i);
  const report = JSON.parse(json);
  assert.equal(report.summary.rubricTermsMatched, 2);
  assert.equal(report.summary.rubricTermsTotal, 2);
  assert.match(report.scoring, /not scored/);
  assert.ok(markdown.includes('| Rubric terms matched, not scored | 2 of 2 |'));
});

test('exports report a restrained pass on a clean case as a full score with unmeasured rates', () => {
  const completedCases = { 'probability-screening-audit': '2026-01-02T00:00:00Z' };
  const progress = normalizeProgressRecord({ annotations: [], completedCases }, REDPEN_CASES);
  const report = JSON.parse(buildJsonReport(REDPEN_CASES, progress));
  assert.equal(report.summary.overall, 100);
  assert.equal(report.summary.recall, null);
  assert.equal(report.summary.precision, null);
  const markdown = buildMarkdownReport(REDPEN_CASES, progress);
  assert.ok(markdown.includes('| Screening test audit | 100% | not measured | not measured | not measured | not measured | yes |'));
  assert.doesNotMatch(markdown, /null|NaN/);
});

test('exports name an accepted secondary type as such', () => {
  const mark = validAnnotation({ caseId: 'geometry-radians-audit', segmentId: 'geom-04', type: 'sign-algebra' });
  assert.match(buildCsvReport(REDPEN_CASES, [mark]), /,correct detection,accepted secondary type,/);
});

test('createEmptyProgress defaults theme to null so the OS color scheme applies on first load', () => {
  const progress = createEmptyProgress();
  assert.equal(progress.theme, null);
});

test('normalizeProgressRecord preserves a null theme and only accepts explicit dark or light', () => {
  const unset = normalizeProgressRecord({ theme: null }, REDPEN_CASES);
  assert.equal(unset.theme, null);
  const dark = normalizeProgressRecord({ theme: 'dark' }, REDPEN_CASES);
  assert.equal(dark.theme, 'dark');
  const light = normalizeProgressRecord({ theme: 'light' }, REDPEN_CASES);
  assert.equal(light.theme, 'light');
  const invalid = normalizeProgressRecord({ theme: 'blue' }, REDPEN_CASES);
  assert.equal(invalid.theme, null);
});

test('sanitizeStudentCode strips path separators, formula prefixes, and trims length', () => {
  assert.equal(sanitizeStudentCode('period-3-row-7'), 'period-3-row-7');
  assert.equal(sanitizeStudentCode('../../etc/passwd'), '....etcpasswd');
  assert.equal(sanitizeStudentCode('=cmd'), 'cmd');
  assert.equal(sanitizeStudentCode('+SUM(A1)'), 'SUM(A1)');
  assert.equal(sanitizeStudentCode('@mention'), 'mention');
  assert.equal(sanitizeStudentCode('a/b\\c:d*e?f"g<h>i|j'), 'abcdefghij');
  assert.equal(sanitizeStudentCode('x'.repeat(100)).length, 64);
  assert.equal(sanitizeStudentCode(null), '');
  assert.equal(sanitizeStudentCode(42), '');
});

test('sanitizeStudentCode neutralizes multi-character and whitespace-padded formula prefixes', () => {
  // Multi-character formula prefixes are fully stripped, not just the first character.
  assert.equal(sanitizeStudentCode('==cmd'), 'cmd');
  assert.equal(sanitizeStudentCode('==double'), 'double');
  assert.equal(sanitizeStudentCode('++cmd'), 'cmd');
  assert.equal(sanitizeStudentCode('--cmd'), 'cmd');
  assert.equal(sanitizeStudentCode('@@cmd'), 'cmd');
  // Leading whitespace, tabs, CR, and LF before a formula character are also stripped.
  assert.equal(sanitizeStudentCode('  =cmd'), 'cmd');
  assert.equal(sanitizeStudentCode('\t=cmd'), 'cmd');
  assert.equal(sanitizeStudentCode('\r=cmd'), 'cmd');
  assert.equal(sanitizeStudentCode('\n=cmd'), 'cmd');
  assert.equal(sanitizeStudentCode(' \t\r\n=cmd'), 'cmd');
  assert.equal(sanitizeStudentCode('  +SUM(A1)'), 'SUM(A1)');
  // Ordinary text and strict finite numbers pass through unchanged.
  assert.equal(sanitizeStudentCode('period-3-row-7'), 'period-3-row-7');
  assert.equal(sanitizeStudentCode('42'), '42');
  assert.equal(sanitizeStudentCode('3.14'), '3.14');
  assert.equal(sanitizeStudentCode('row-7'), 'row-7');
});

test('normalizeProgressRecord stores a sanitized student code', () => {
  const progress = normalizeProgressRecord({ studentCode: '=HYPERLINK("bad")' }, REDPEN_CASES);
  assert.equal(progress.studentCode, 'HYPERLINK(bad)');
  const multiPrefix = normalizeProgressRecord({ studentCode: '==cmd' }, REDPEN_CASES);
  assert.equal(multiPrefix.studentCode, 'cmd');
  const empty = normalizeProgressRecord({}, REDPEN_CASES);
  assert.equal(empty.studentCode, '');
});

test('export filenames include the sanitized student code when set', () => {
  assert.deepEqual(exportFileNames('2026-01-03', 'row-7'), {
    csv: 'redpen-report-row-7-2026-01-03.csv',
    json: 'redpen-report-row-7-2026-01-03.json',
    markdown: 'redpen-report-row-7-2026-01-03.md'
  });
  assert.deepEqual(exportFileNames('2026-01-03', ''), {
    csv: 'redpen-report-2026-01-03.csv',
    json: 'redpen-report-2026-01-03.json',
    markdown: 'redpen-report-2026-01-03.md'
  });
  assert.equal(exportFileNames('2026-01-03', '=bad/code').csv, 'redpen-report-bad-code-2026-01-03.csv');
});

test('CSV export includes the student code row when set', () => {
  const csv = buildCsvReport(REDPEN_CASES, [validAnnotation()], {}, 'row-7');
  const lines = csv.trimEnd().split('\n');
  assert.equal(lines[1].startsWith('student_code,'), true);
  assert.match(lines[1], /row-7/);
});

test('CSV export never leaks missed faults for unrevealed cases', () => {
  // One annotation on an unrevealed case: no missed-fault rows may appear.
  const csv = buildCsvReport(REDPEN_CASES, [validAnnotation()], {});
  assert.doesNotMatch(csv, /^missed-fault,/m);
  // Same annotation on a revealed case: missed-fault rows appear for the faults not caught.
  const revealed = buildCsvReport(REDPEN_CASES, [validAnnotation()], { 'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z' });
  assert.match(revealed, /^missed-fault,algebra-quadratic-audit,/m);
});

test('Markdown export lists missed faults for revealed cases only', () => {
  const progress = normalizeProgressRecord({
    annotations: [validAnnotation()],
    completedCases: { 'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z' }
  }, REDPEN_CASES);
  const markdown = buildMarkdownReport(REDPEN_CASES, progress);
  assert.match(markdown, /### Missed faults in Quadratic answer audit/);
  // quad-03 was caught (validAnnotation targets it), so quad-04 and quad-06 are missed.
  assert.match(markdown, /Step 4/);
  assert.match(markdown, /Step 6/);
  assert.doesNotMatch(markdown, /Step 3:/);
});

test('Markdown export includes the student code when set', () => {
  const progress = normalizeProgressRecord({ studentCode: 'row-7', annotations: [] }, REDPEN_CASES);
  const markdown = buildMarkdownReport(REDPEN_CASES, progress);
  assert.match(markdown, /Student code: row-7/);
});

test('JSON export includes the student code when set', () => {
  const progress = normalizeProgressRecord({ studentCode: 'row-7', annotations: [] }, REDPEN_CASES);
  const report = JSON.parse(buildJsonReport(REDPEN_CASES, progress));
  assert.equal(report.studentCode, 'row-7');
});
