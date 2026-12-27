import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REDPEN_CASES, getCaseById } from '../src/cases.js';
import { evaluateCaseAttempt } from '../src/scoring.js';
import { buildJsonReport } from '../src/exporters.js';
import { createDemoAnnotations } from '../src/demo.js';
import { EXAMPLE_CUSTOM_CASE, toPracticeCase, validateCustomCase } from '../src/custom-cases.js';
import {
  CLASS_LIMITS, IMPORTED_CLASS_LABEL, SYNTHETIC_CLASS_LABEL, buildClassCsv, buildClassMarkdown, classCases, classFileNames, gapLabel,
  mergeStudentReports, parseStudentReport, percentLabel, reteachHeadline, reteachReason, summarizeClass, syntheticClassReports
} from '../src/class-insight.js';

const QUAD = getCaseById('algebra-quadratic-audit');
const AT = '2026-01-01T00:00:00.000Z';
// marks maps a step number to [type, confidence].
function studentReport(code, marks, { caseData = QUAD, complete = true, generatedAt = AT, at = AT } = {}) {
  const annotations = Object.entries(marks).map(([step, [type, confidence]]) => ({
    id: `${code}-${step}`, caseId: caseData.id, segmentId: caseData.segments[step - 1].id, type, confidence, correction: 'A repair with words.', at, source: 'student'
  }));
  return buildJsonReport([caseData], { studentCode: code, annotations, completedCases: complete ? { [caseData.id]: at } : {} }, generatedAt);
}
const read = (text, cases = REDPEN_CASES) => {
  const result = parseStudentReport(text, cases);
  assert.equal(result.ok, true, result.message);
  return result.report;
};
const SIGN = 'sign-algebra';
const smallClass = () => [
  read(studentReport('a', { 3: [SIGN, 90], 4: [SIGN, 80], 1: [SIGN, 70] })),
  read(studentReport('b', { 3: ['unit-mismatch', 60], 2: [SIGN, 100] })),
  read(studentReport('c', { 3: [SIGN, 75], 1: [SIGN, 90] })),
  read(studentReport('d', {}))
];

test('class totals match a hand count on a four student class', () => {
  const summary = summarizeClass(QUAD, smallClass());
  assert.equal(summary.students, 4);
  const [one, two, three, four, five, six] = summary.steps;
  assert.deepEqual([one.flagged, one.catchRate, one.falseAlarmRate, one.meanConfidence, one.gap], [2, null, 50, 80, 80]);
  assert.deepEqual([two.flagged, two.falseAlarmRate, two.gap], [1, 25, 100]);
  assert.deepEqual([three.flagged, three.catchRate, three.falseAlarmRate, three.typeCorrect, three.meanConfidence, three.gap], [3, 75, null, 2, 75, -25]);
  assert.deepEqual([four.flagged, four.catchRate], [1, 25]);
  assert.deepEqual([five.flagged, five.meanConfidence, five.gap], [0, null, null]);
  assert.deepEqual([six.catchRate, six.misjudged], [0, 4]);
  // 4 catches in 12 chances, 3 false alarms in 16 chances, 565 confidence points over 7 marks.
  assert.deepEqual([summary.catchRate, summary.falseAlarmRate, summary.markCount, summary.meanConfidence, summary.gap], [33.3, 18.8, 7, 80.7, 23.6]);
  assert.equal(summary.reteach, six);
});

test('class rates agree with the scoring engine for a single student', () => {
  const marks = { 1: [SIGN, 70], 3: [SIGN, 90], 6: ['logical-leap', 80] };
  const summary = summarizeClass(QUAD, [read(studentReport('solo', marks))]);
  const annotations = JSON.parse(studentReport('solo', marks)).annotations.map((item) => ({ ...item, type: item.chosenType }));
  const evaluation = evaluateCaseAttempt(QUAD, annotations);
  assert.equal(summary.catchRate, evaluation.recall);
  assert.equal(summary.falseAlarmRate, evaluation.falseAlarmRate);
  assert.equal(summary.steps.reduce((sum, step) => sum + step.typeCorrect, 0), evaluation.typeCorrectCount);
});

test('the reteach step can be a correct step that the class rejected', () => {
  const caught = { 3: [SIGN, 90], 4: [SIGN, 90], 6: ['logical-leap', 90] };
  const summary = summarizeClass(QUAD, [
    read(studentReport('a', { ...caught, 5: [SIGN, 80] })),
    read(studentReport('b', caught))
  ]);
  assert.equal(summary.reteach.label, 'Step 5');
  assert.equal(reteachReason(summary), '1 of 2 students flagged this step, but it is correct.');
  const perfect = summarizeClass(QUAD, [read(studentReport('a', caught))]);
  assert.equal(perfect.reteach, null);
  assert.equal(reteachHeadline(perfect), 'No step needs reteaching');
});

test('a tie for the reteach step goes to more wrong types and then to the earlier step', () => {
  const tied = summarizeClass(QUAD, [read(studentReport('a', { 3: [SIGN, 90] })), read(studentReport('b', { 4: [SIGN, 90], 6: ['unit-mismatch', 90] }))]);
  assert.equal(tied.reteach.label, 'Step 6');
  assert.equal(summarizeClass(QUAD, [read(studentReport('a', {}))]).reteach.label, 'Step 3');
});

test('an unfinished pass is counted beside the class and never inside a rate', () => {
  const physics = getCaseById('physics-projectile-audit');
  const annotations = [{ id: 'x', caseId: QUAD.id, segmentId: 'quad-01', type: SIGN, confidence: 99, correction: 'Words here.', at: AT, source: 'student' }];
  const partial = read(buildJsonReport(REDPEN_CASES, { studentCode: 'e', annotations, completedCases: { [physics.id]: AT } }, AT));
  const summary = summarizeClass(QUAD, [...smallClass(), partial]);
  assert.equal(summary.students, 4);
  assert.equal(summary.unfinished, 1);
  assert.equal(summary.steps[0].flagged, 2);
  assert.deepEqual(classCases(REDPEN_CASES, [partial]).map((item) => item.id), [physics.id]);
});

test('files that are not finished student reports are refused with a reason', () => {
  const broken = (change) => {
    const report = JSON.parse(studentReport('a', { 3: [SIGN, 90] }));
    change(report);
    return JSON.stringify(report);
  };
  for (const text of ['', '{', 'null', '[]', '{"schema":"redpen-case/v1"}', undefined, 'x'.repeat(CLASS_LIMITS.reportBytes + 1),
    studentReport('a', { 3: [SIGN, 90] }, { complete: false }),
    broken((report) => { report.generatedAt = 'soon'; }),
    broken((report) => { report.cases[0].complete = 'yes'; }),
    broken((report) => { report.cases[0] = null; }),
    broken((report) => { report.annotations[0].segmentId = 'quad-99'; }),
    broken((report) => { report.annotations[0].chosenType = '<b>'; }),
    broken((report) => { report.annotations[0].confidence = 400; }),
    broken((report) => { report.annotations[0].confidence = '90'; })
  ]) {
    const result = parseStudentReport(text, REDPEN_CASES);
    assert.equal(result.ok, false);
    assert.ok(result.message.length > 10);
  }
});

test('a Show me tour export never counts as a student', () => {
  const tour = buildJsonReport(REDPEN_CASES, { annotations: createDemoAnnotations(), completedCases: { 'physics-projectile-audit': AT } }, AT);
  assert.match(parseStudentReport(tour, REDPEN_CASES).message, /Show me tour/);
});

test('the answer key comes from this browser, so an edited verdict in a report changes nothing', () => {
  const honest = JSON.parse(studentReport('a', { 1: [SIGN, 90] }));
  const edited = structuredClone(honest);
  edited.annotations[0].detection = 'correct detection';
  edited.annotations[0].expectedType = SIGN;
  edited.summary.overall = 100;
  assert.deepEqual(summarizeClass(QUAD, [read(JSON.stringify(edited))]), summarizeClass(QUAD, [read(JSON.stringify(honest))]));
});

test('one student counts once, with the newer report winning in either order', () => {
  const older = read(studentReport('Row 7', { 3: [SIGN, 90] }));
  const newer = read(studentReport('row 7', { 4: [SIGN, 90] }, { generatedAt: '2026-01-02T00:00:00.000Z' }));
  for (const order of [[older, newer], [newer, older]]) {
    const merged = mergeStudentReports([], order);
    assert.equal(merged.reports.length, 1);
    assert.equal(merged.repeated, 1);
    assert.equal(merged.reports[0], newer);
  }
});

test('reports without a code are told apart by their work', () => {
  const same = studentReport('', { 3: [SIGN, 90] });
  const other = studentReport('', { 3: [SIGN, 90] }, { at: '2026-01-01T00:00:01.000Z' });
  assert.equal(mergeStudentReports([read(same)], [read(same)]).reports.length, 1);
  assert.equal(mergeStudentReports([read(same)], [read(other)]).reports.length, 2);
});

test('a class stops at its size limit and says how many reports were left out', () => {
  const base = read(studentReport('a', {}));
  const many = Array.from({ length: CLASS_LIMITS.reports + 3 }, (_, index) => ({ ...base, key: `code:${index}` }));
  const merged = mergeStudentReports([], many);
  assert.equal(merged.reports.length, CLASS_LIMITS.reports);
  assert.equal(merged.overLimit, 3);
});

test('reports on a shared custom case line up by id and need the case file first', () => {
  const custom = toPracticeCase(validateCustomCase(EXAMPLE_CUSTOM_CASE).value);
  const text = studentReport('a', { 3: [SIGN, 90] }, { caseData: custom });
  assert.match(parseStudentReport(text, REDPEN_CASES).message, /Import its case file/);
  const summary = summarizeClass(custom, [read(text, [...REDPEN_CASES, custom])]);
  assert.equal(summary.steps[2].catchRate, 100);
  assert.equal(summary.reteach.label, 'Step 4');
});

test('the synthetic cohort is 24 fixed students that pass the real report reader', () => {
  const texts = syntheticClassReports();
  assert.equal(texts.length, 24);
  assert.deepEqual(texts, syntheticClassReports());
  const reports = mergeStudentReports([], texts.map((text) => read(text))).reports;
  assert.equal(reports.length, 24);
  const summary = summarizeClass(QUAD, reports);
  assert.deepEqual(summary.steps.map((step) => step.flagged), [1, 6, 19, 14, 2, 7, 4]);
  assert.deepEqual(summary.steps.map((step) => step.typeCorrect), [0, 0, 17, 11, 0, 5, 0]);
  assert.equal(summary.reteach.label, 'Step 6');
  assert.equal(reteachReason(summary), '17 of 24 students missed this seeded fault. Error type is Logical leap.');
});

test('the synthetic cohort carries its honesty label on every surface and real reports never do', () => {
  assert.equal(SYNTHETIC_CLASS_LABEL, 'Synthetic sample class, not a real pilot');
  const summary = summarizeClass(QUAD, smallClass());
  const rows = buildClassCsv(summary, { synthetic: true }).trim().split('\n').slice(1);
  assert.equal(rows.length, 8);
  assert.ok(rows.every((row) => row.startsWith(`"${SYNTHETIC_CLASS_LABEL}",`)));
  assert.ok(buildClassMarkdown(summary, { synthetic: true }).includes(`**${SYNTHETIC_CLASS_LABEL}**`));
  assert.ok(classFileNames(summary, true, '2026-01-01').csv.includes('synthetic-sample'));
  for (const text of [buildClassCsv(summary), buildClassMarkdown(summary)]) {
    assert.ok(text.includes(IMPORTED_CLASS_LABEL) && !text.includes('Synthetic'));
  }
  const panel = readFileSync(new URL('../src/class-panel.js', import.meta.url), 'utf8');
  assert.ok(panel.includes('badge.textContent = SYNTHETIC_CLASS_LABEL;') && panel.includes('badge.hidden = !synthetic;'));
  assert.ok(panel.includes('mergeStudentReports(synthetic ? [] : reports, accepted)'), 'real reports could join the synthetic class');
});

test('class exports neutralize formulas and markup but keep real negative numbers', () => {
  const custom = toPracticeCase(validateCustomCase({
    ...EXAMPLE_CUSTOM_CASE,
    title: '=cmd|calc',
    steps: [{ text: '+1 <script>x</script>', fault: null }, { text: '\u2212 fine', fault: null }, { text: '@SUM(A1), "quoted"', fault: { type: SIGN, repair: '-2 [link](javascript:x)' } }]
  }).value);
  const summary = summarizeClass(custom, [read(studentReport('a', { 1: [SIGN, 60] }, { caseData: custom }), [custom]), read(studentReport('b', { 3: [SIGN, 60] }, { caseData: custom }), [custom])]);
  const csv = buildClassCsv(summary);
  assert.ok(csv.includes(",'=cmd|calc,") && csv.includes(",'+1 <script>") && csv.includes(',"\'@SUM(A1), ""quoted""",'));
  assert.ok(!/(?:^|,)"?[=+@]/m.test(csv));
  assert.ok(/,60,-40,/.test(csv), csv);
  const markdown = buildClassMarkdown(summary);
  assert.ok(markdown.includes("'=cmd\\|calc") && !markdown.includes('<script>') && !markdown.includes('[link]('));
  assert.ok(!/^\| ?[=+@]/m.test(markdown));
});

test('class labels read plainly and never show an unmeasured rate as zero', () => {
  assert.deepEqual([percentLabel(null), percentLabel(0), gapLabel(null), gapLabel(0), gapLabel(8.6), gapLabel(-16.2)],
    ['n/a', '0%', 'n/a', '0 points', '8.6 points over', '16.2 points under']);
});
