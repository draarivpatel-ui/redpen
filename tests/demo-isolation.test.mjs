import test from 'node:test';
import assert from 'node:assert/strict';
import { REDPEN_CASES, getCaseById } from '../src/cases.js';
import { JUDGE_DEMO_SCRIPT, createDemoAnnotation, createDemoAnnotations } from '../src/demo.js';
import { evaluateCaseAttempt, evaluatePortfolio, finishNeedsConfirmation } from '../src/scoring.js';

const DEMO_CASE = JUDGE_DEMO_SCRIPT.caseId;
const OTHER_CASE = REDPEN_CASES.find((item) => item.id !== DEMO_CASE).id;

// P1 #1: a completed tour must never expose the answer key of any case other than the
// scripted demo case. These tests prove the data layer keeps demo evidence strictly
// isolated so no UI path can leak one case's answers into another case's scoring.

test('demo annotations only ever reference the scripted demo case', () => {
  const annotations = createDemoAnnotations();
  for (const annotation of annotations) {
    assert.equal(annotation.caseId, DEMO_CASE, `demo annotation leaked to ${annotation.caseId}`);
    assert.equal(annotation.source, 'demo');
  }
});

test('every scripted demo action targets a segment inside the demo case only', () => {
  const demoCase = getCaseById(DEMO_CASE);
  assert.ok(demoCase);
  const allSegmentIds = new Set(REDPEN_CASES.flatMap((item) => item.segments.map((segment) => segment.id)));
  for (const action of JUDGE_DEMO_SCRIPT.actions) {
    assert.ok(allSegmentIds.has(action.segmentId), `unknown segment ${action.segmentId}`);
    assert.ok(
      demoCase.segments.some((segment) => segment.id === action.segmentId),
      `demo action ${action.segmentId} targets a segment outside ${DEMO_CASE}`
    );
  }
});

test('demo evidence for the demo case changes no other case evaluation', () => {
  const annotations = createDemoAnnotations();
  for (const caseData of REDPEN_CASES) {
    if (caseData.id === DEMO_CASE) continue;
    const empty = evaluateCaseAttempt(caseData, []);
    const withDemo = evaluateCaseAttempt(caseData, annotations);
    assert.equal(withDemo.correctDetections, empty.correctDetections, caseData.id);
    assert.equal(withDemo.falsePositives, empty.falsePositives, caseData.id);
    assert.equal(withDemo.faultCount, empty.faultCount, caseData.id);
    assert.equal(withDemo.overall, empty.overall, caseData.id);
  }
});

test('a portfolio of pure demo evidence reports zero attempted student cases outside the demo case', () => {
  const annotations = createDemoAnnotations();
  const revealed = { [DEMO_CASE]: '2026-01-01T12:00:00.000Z' };
  const portfolio = evaluatePortfolio(REDPEN_CASES, annotations, revealed);
  // Only the demo case may show as attempted or revealed.
  assert.equal(portfolio.attemptedCases, 1);
  assert.equal(portfolio.revealedCases, 1);
  for (const evaluation of portfolio.evaluations) {
    assert.equal(evaluation.caseId, DEMO_CASE, `unexpected evaluation for ${evaluation.caseId}`);
  }
});

test('demo revealed cases do not inflate the seeded fault total of any other case', () => {
  const annotations = createDemoAnnotations();
  // Simulate the P1 #1 exploit: demo state reveals every case, then the portfolio is read.
  const allRevealedDemo = Object.fromEntries(REDPEN_CASES.map((item) => [item.id, '2026-01-01T12:00:00.000Z']));
  const portfolio = evaluatePortfolio(REDPEN_CASES, annotations, allRevealedDemo);
  // Even if every case were marked revealed in some leaked state, the demo annotations
  // only touch the demo case, so every other case must report zero caught faults.
  for (const evaluation of portfolio.evaluations) {
    if (evaluation.caseId === DEMO_CASE) continue;
    assert.equal(evaluation.correctDetections, 0, `${evaluation.caseId} reports caught faults from demo evidence`);
    assert.equal(evaluation.falsePositives, 0, `${evaluation.caseId} reports false alarms from demo evidence`);
    assert.equal(evaluation.markedCount, 0, `${evaluation.caseId} reports marks from demo evidence`);
  }
});

test('demo annotations and student annotations for the same case are scored independently', () => {
  const demoCase = getCaseById(DEMO_CASE);
  const demoAnnotations = createDemoAnnotations();
  // A student mark on a segment the demo did not touch.
  const untouchedSegment = demoCase.segments.find(
    (segment) => !JUDGE_DEMO_SCRIPT.actions.some((action) => action.segmentId === segment.id)
  );
  assert.ok(untouchedSegment, 'expected a segment the demo script does not mark');
  const studentAnnotation = {
    id: `${DEMO_CASE}:${untouchedSegment.id}:student`,
    caseId: DEMO_CASE,
    segmentId: untouchedSegment.id,
    type: 'unit-mismatch',
    correction: 'Check the unit conversion before accepting this step.',
    confidence: 80,
    at: '2026-01-02T12:00:00.000Z',
    source: 'student'
  };
  const demoOnly = evaluateCaseAttempt(demoCase, demoAnnotations);
  const studentOnly = evaluateCaseAttempt(demoCase, [studentAnnotation]);
  const mixed = evaluateCaseAttempt(demoCase, [...demoAnnotations, studentAnnotation]);
  // The demo marks 4 segments; the student mark adds exactly one more marked segment.
  assert.equal(demoOnly.markedCount, 4);
  assert.equal(studentOnly.markedCount, 1);
  assert.equal(mixed.markedCount, 5);
});

// P1 #2: a pending finish confirmation must never survive a mode switch. The data-level
// guarantee is that finishNeedsConfirmation reads only the active annotation list, so a
// confirmation opened in student mode has no meaning once the annotation list changes.

test('finishNeedsConfirmation reads only the annotations passed for the active case', () => {
  const demoCase = getCaseById(DEMO_CASE);
  const otherCase = getCaseById(OTHER_CASE);
  const demoAnnotations = createDemoAnnotations();
  // Demo annotations exist for the demo case, so finishing the demo case needs no confirmation.
  assert.equal(finishNeedsConfirmation(demoCase, demoAnnotations), false);
  // The same demo annotations say nothing about any other case.
  assert.equal(finishNeedsConfirmation(otherCase, demoAnnotations), true);
  // An empty list always needs confirmation for any case.
  assert.equal(finishNeedsConfirmation(demoCase, []), true);
  assert.equal(finishNeedsConfirmation(otherCase, []), true);
});

test('finishNeedsConfirmation for the demo case flips as soon as the first demo mark lands', () => {
  const demoCase = getCaseById(DEMO_CASE);
  assert.equal(finishNeedsConfirmation(demoCase, []), true);
  const firstMark = [createDemoAnnotation(JUDGE_DEMO_SCRIPT.actions[0], 0)];
  assert.equal(finishNeedsConfirmation(demoCase, firstMark), false);
});

test('no case in the bank shares a segment id with the demo script outside the demo case', () => {
  const demoSegmentIds = new Set(JUDGE_DEMO_SCRIPT.actions.map((action) => action.segmentId));
  for (const caseData of REDPEN_CASES) {
    if (caseData.id === DEMO_CASE) continue;
    for (const segment of caseData.segments) {
      assert.equal(demoSegmentIds.has(segment.id), false, `${caseData.id}/${segment.id} collides with a demo segment`);
    }
  }
});

test('every demo confidence value is inside the enforced 50-100 domain', () => {
  for (const action of JUDGE_DEMO_SCRIPT.actions) {
    assert.ok(
      Number.isFinite(action.confidence) && action.confidence >= 50 && action.confidence <= 100,
      `demo action ${action.segmentId} has confidence ${action.confidence}, outside 50-100`
    );
  }
  for (const annotation of createDemoAnnotations()) {
    assert.ok(
      annotation.confidence >= 50 && annotation.confidence <= 100,
      `demo annotation ${annotation.segmentId} has confidence ${annotation.confidence}, outside 50-100`
    );
  }
});
