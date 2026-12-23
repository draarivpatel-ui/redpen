import test from 'node:test';
import assert from 'node:assert/strict';
import {
  radarAngle,
  radarPoint,
  clampRadarValue,
  radarPolygonPoints,
  radarRingPoints,
  radarAxisLines,
  blindSpotSummary
} from '../src/radar.js';
import { JUDGE_DEMO_SCRIPT, createDemoAnnotation, createDemoAnnotations } from '../src/demo.js';
import { REDPEN_CASES, getCaseById } from '../src/cases.js';
import { evaluateCaseAttempt, evaluatePortfolio } from '../src/scoring.js';
import { ERROR_TYPE_IDS } from '../src/taxonomy.js';

test('radarAngle starts at the top of the chart', () => {
  assert.equal(radarAngle(0, 5), -Math.PI / 2);
});

test('radarAngle distributes categories evenly around the circle', () => {
  assert.equal(radarAngle(1, 4), 0);
  assert.equal(radarAngle(2, 4), Math.PI / 2);
});

test('radarAngle rejects invalid indexes and category counts', () => {
  assert.throws(() => radarAngle(0, 2), /at least three/);
  assert.throws(() => radarAngle(5, 5), /at least three/);
  assert.throws(() => radarAngle(-1, 5), /at least three/);
});

test('radarPoint places the zero index directly above the center', () => {
  const point = radarPoint(160, 124, 80, 0, 5);
  assert.equal(point.x, 160);
  assert.equal(point.y, 44);
});

test('clampRadarValue clamps nonfinite and out-of-range values', () => {
  assert.equal(clampRadarValue(2), 1);
  assert.equal(clampRadarValue(-1), 0);
  assert.equal(clampRadarValue(Number.NaN), 0);
  assert.equal(clampRadarValue(0.42), 0.42);
});

test('radarPolygonPoints emits one coordinate pair per value', () => {
  const points = radarPolygonPoints([1, 0.5, 0, 0.75, 1], 160, 124, 80).split(' ');
  assert.equal(points.length, 5);
  for (const pair of points) assert.match(pair, /^\d+(?:\.\d+)?,\d+(?:\.\d+)?$/);
});

test('radarPolygonPoints requires at least three values', () => {
  assert.throws(() => radarPolygonPoints([1, 1], 0, 0, 10), /at least three/);
});

test('radarRingPoints emits a closed polygon vertex set for the category count', () => {
  const points = radarRingPoints(5, 160, 124, 80).split(' ');
  assert.equal(points.length, 5);
  assert.equal(points[0], '160,44');
});

test('radarAxisLines emits one centered line per category', () => {
  const lines = radarAxisLines(5, 160, 124, 80);
  assert.equal(lines.length, 5);
  for (const line of lines) {
    assert.equal(line.x1, 160);
    assert.equal(line.y1, 124);
  }
});

test('blindSpotSummary explains the empty state before a case is revealed', () => {
  assert.match(blindSpotSummary([]), /No catch rate is measured yet/);
  assert.match(blindSpotSummary([{ untested: true }]), /No catch rate is measured yet/);
  assert.doesNotMatch(blindSpotSummary([{ untested: true }]), /percent/);
});

test('blindSpotSummary names weakest and strongest measured categories', () => {
  const summary = blindSpotSummary([
    { name: 'Sign / algebra', catchRate: 0.4, catchPercent: 40, untested: false },
    { name: 'Unit mismatch', catchRate: 0.9, catchPercent: 90, untested: false }
  ]);
  assert.match(summary, /Sign \/ algebra is the weakest/);
  assert.match(summary, /Unit mismatch is strongest/);
});

test('blindSpotSummary reports a tie instead of naming one category as weakest and strongest', () => {
  const measured = (name, catchRate) => ({ name, catchRate, catchPercent: Math.round(catchRate * 1000) / 10, untested: false });
  const untested = { name: 'Sign / algebra', catchRate: 0, catchPercent: 0, untested: true };
  assert.equal(blindSpotSummary([measured('Unit mismatch', 1), untested]), 'Unit mismatch is the only measured category so far, at 100 percent.');
  assert.equal(
    blindSpotSummary([measured('Unit mismatch', 1), measured('Logical leap', 1), measured('Boundary error', 1), untested, untested]),
    'All 3 measured categories are tied at 100 percent.'
  );
  assert.equal(
    blindSpotSummary([measured('Unit mismatch', 2 / 3), measured('Logical leap', 4 / 6)]),
    'All 2 measured categories are tied at 66.7 percent.'
  );
  assert.equal(
    blindSpotSummary([measured('Unit mismatch', 1), measured('Logical leap', 1), measured('Boundary error', 0.5)]),
    'Boundary error is the weakest measured category at 50 percent. Unit mismatch is strongest at 100 percent.'
  );
});

test('guided demo radar summary reports the tie between its three measured categories', () => {
  const complete = evaluatePortfolio(REDPEN_CASES, createDemoAnnotations(), { [JUDGE_DEMO_SCRIPT.caseId]: true });
  assert.equal(complete.blindSpots.filter((spot) => !spot.untested).length, 3);
  assert.equal(blindSpotSummary(complete.blindSpots), 'All 3 measured categories are tied at 100 percent.');
});

test('judge demo targets an existing case and valid segments', () => {
  const caseData = getCaseById(JUDGE_DEMO_SCRIPT.caseId);
  assert.ok(caseData);
  for (const action of JUDGE_DEMO_SCRIPT.actions) {
    assert.ok(caseData.segments.some((segment) => segment.id === action.segmentId), action.segmentId);
  }
});

test('judge demo uses only canonical error type ids', () => {
  for (const action of JUDGE_DEMO_SCRIPT.actions) assert.ok(ERROR_TYPE_IDS.includes(action.type));
});

test('judge demo contains one deliberate false alarm for precision feedback', () => {
  const caseData = getCaseById(JUDGE_DEMO_SCRIPT.caseId);
  const falseMarks = JUDGE_DEMO_SCRIPT.actions.filter((action) => {
    const segment = caseData.segments.find((item) => item.id === action.segmentId);
    return segment && !segment.fault;
  });
  assert.equal(falseMarks.length, 1);
  assert.equal(falseMarks[0].segmentId, 'proj-02');
});

test('createDemoAnnotation produces deterministic ids, timestamps, and demo source', () => {
  const action = JUDGE_DEMO_SCRIPT.actions[0];
  assert.deepEqual(createDemoAnnotation(action, 0), {
    id: 'demo-proj-03',
    caseId: 'physics-projectile-audit',
    segmentId: 'proj-03',
    type: 'unit-mismatch',
    correction: action.correction,
    confidence: 92,
    at: '2026-01-01T12:00:00.000Z',
    source: 'demo'
  });
});

test('createDemoAnnotations creates one annotation per scripted action', () => {
  const annotations = createDemoAnnotations();
  assert.equal(annotations.length, JUDGE_DEMO_SCRIPT.actions.length);
  assert.deepEqual(annotations.map((item) => item.segmentId), ['proj-03', 'proj-05', 'proj-02', 'proj-07']);
});

test('demo corrections contain every rubric term for the true faulty segments', () => {
  const caseData = getCaseById(JUDGE_DEMO_SCRIPT.caseId);
  const annotations = createDemoAnnotations();
  for (const annotation of annotations) {
    const segment = caseData.segments.find((item) => item.id === annotation.segmentId);
    if (!segment.fault) continue;
    const evaluation = evaluateCaseAttempt(caseData, [annotation]);
    assert.equal(evaluation.rubricTermsMatched, evaluation.rubricTermsTotal, annotation.segmentId);
    assert.ok(evaluation.rubricTermsTotal >= 2, annotation.segmentId);
  }
});

test('guided demo produces the intended precision and recall demonstration', () => {
  const caseData = getCaseById(JUDGE_DEMO_SCRIPT.caseId);
  const evaluation = evaluateCaseAttempt(caseData, createDemoAnnotations());
  assert.equal(evaluation.correctDetections, 3);
  assert.equal(evaluation.falsePositives, 1);
  assert.equal(evaluation.precision, 75);
  assert.equal(evaluation.recall, 100);
  assert.equal(evaluation.typeAccuracy, 100);
});

test('guided demo rates wait for the reveal the same way student evidence does', () => {
  const annotations = createDemoAnnotations();
  const running = evaluatePortfolio(REDPEN_CASES, annotations);
  assert.equal(running.precision, 75);
  assert.equal(running.recall, null);
  assert.equal(running.falseAlarmRate, null);
  assert.equal(running.overall, null);
  assert.equal(running.totalSeededFaults, 0);
  assert.equal(running.unfinished.caught, 3);
  assert.ok(running.blindSpots.every((spot) => spot.untested));
  const complete = evaluatePortfolio(REDPEN_CASES, annotations, { [JUDGE_DEMO_SCRIPT.caseId]: true });
  assert.equal(complete.recall, 100);
  assert.equal(complete.falseAlarmRate, 25);
  assert.equal(complete.totalSeededFaults, 3);
  assert.equal(complete.blindSpots.find((spot) => spot.id === 'unit-mismatch').seeded, 1);
  assert.equal(complete.blindSpots.find((spot) => spot.id === 'boundary-error').falseFlags, 1);
});

test('guided demo evaluation is deterministic across repeated runs', () => {
  const caseData = getCaseById(JUDGE_DEMO_SCRIPT.caseId);
  const first = evaluateCaseAttempt(caseData, createDemoAnnotations());
  const second = evaluateCaseAttempt(caseData, createDemoAnnotations());
  assert.deepEqual(first, second);
});
