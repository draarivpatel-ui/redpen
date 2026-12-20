import test from 'node:test';
import assert from 'node:assert/strict';
import { REDPEN_CASES, getCaseById } from '../src/cases.js';
import {
  clampConfidence,
  latestAnnotationsBySegment,
  evaluateCaseAttempt,
  attemptedCaseIds,
  computeBlindSpots,
  evaluatePortfolio,
  nextPracticeRecommendation,
  annotationOutcome
} from '../src/scoring.js';

function annotation(caseId, segmentId, type, confidence = 80, correction = null, atIndex = 0) {
  const caseData = getCaseById(caseId);
  const segment = caseData.segments.find((item) => item.id === segmentId);
  return {
    id: `${caseId}:${segmentId}:${atIndex}`,
    caseId,
    segmentId,
    type,
    confidence,
    correction: correction || (segment.fault ? segment.fault.correction : 'This clean step should be checked against the problem boundary before it is accepted.'),
    at: new Date(Date.UTC(2026, 0, 1, 12, 0, atIndex)).toISOString(),
    source: 'student'
  };
}

test('clampConfidence rounds finite values into the zero to one hundred range', () => {
  assert.equal(clampConfidence(88.4), 88);
  assert.equal(clampConfidence(-20), 0);
  assert.equal(clampConfidence(130), 100);
  assert.equal(clampConfidence('72'), 72);
});

test('clampConfidence uses the neutral fallback for nonnumeric input', () => {
  assert.equal(clampConfidence('not a number'), 60);
  assert.equal(clampConfidence(undefined), 60);
});

test('latestAnnotationsBySegment keeps the last annotation for one segment', () => {
  const first = annotation('algebra-quadratic-audit', 'quad-03', 'logical-leap', 50, null, 0);
  const second = annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 90, null, 1);
  const latest = latestAnnotationsBySegment([first, second], 'algebra-quadratic-audit');
  assert.equal(latest.get('quad-03'), second);
  assert.equal(latest.size, 1);
});

test('empty case evaluation has zero counts and zero overall score', () => {
  const evaluation = evaluateCaseAttempt(getCaseById('algebra-quadratic-audit'), []);
  assert.equal(evaluation.markedCount, 0);
  assert.equal(evaluation.correctDetections, 0);
  assert.equal(evaluation.overall, 0);
  assert.equal(evaluation.allFaultsCaught, false);
  assert.equal(evaluation.missedFaults, 3);
});

test('two correct detections with one miss produce the deterministic calibration score', () => {
  const annotations = [
    annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 100, null, 0),
    annotation('algebra-quadratic-audit', 'quad-04', 'sign-algebra', 100, null, 1)
  ];
  const evaluation = evaluateCaseAttempt(getCaseById('algebra-quadratic-audit'), annotations);
  assert.equal(evaluation.precision, 100);
  assert.equal(evaluation.recall, 66.7);
  assert.equal(evaluation.f1, 80);
  assert.equal(evaluation.typeAccuracy, 100);
  assert.equal(evaluation.correctionMean, 100);
  assert.equal(evaluation.calibrationScore, 100);
  assert.equal(evaluation.overall, 79.7);
});

test('one careful catch cannot dominate the overall score when two faults are missed', () => {
  const caseData = getCaseById('algebra-quadratic-audit');
  const evaluation = evaluateCaseAttempt(caseData, [
    annotation(caseData.id, 'quad-03', 'sign-algebra', 100, null, 0)
  ]);
  assert.equal(evaluation.recall, 33.3);
  assert.ok(evaluation.overall < 60, `overall ${evaluation.overall} should stay below 60`);
});

test('catching every fault with correct type and reference correction yields a perfect overall score', () => {
  const caseData = getCaseById('algebra-quadratic-audit');
  const annotations = caseData.segments.filter((segment) => segment.fault).map((segment, index) => (
    annotation(caseData.id, segment.id, segment.fault.type, 100, segment.fault.correction, index)
  ));
  const evaluation = evaluateCaseAttempt(caseData, annotations);
  assert.equal(evaluation.overall, 100);
  assert.equal(evaluation.allFaultsCaught, true);
});

test('wrong type is counted separately while the faulty step still counts as detected', () => {
  const evaluation = evaluateCaseAttempt(getCaseById('algebra-quadratic-audit'), [
    annotation('algebra-quadratic-audit', 'quad-03', 'logical-leap', 90)
  ]);
  assert.equal(evaluation.correctDetections, 1);
  assert.equal(evaluation.wrongType, 1);
  assert.equal(evaluation.typeAccuracy, 0);
});

test('false positives reduce precision and create false alarm segment results', () => {
  const caseData = getCaseById('physics-projectile-audit');
  const evaluation = evaluateCaseAttempt(caseData, [
    annotation(caseData.id, 'proj-03', 'unit-mismatch', 90),
    annotation(caseData.id, 'proj-02', 'boundary-error', 40)
  ]);
  assert.equal(evaluation.correctDetections, 1);
  assert.equal(evaluation.falsePositives, 1);
  assert.equal(evaluation.precision, 50);
  assert.equal(evaluation.falseAlarmRate, 25);
  assert.equal(evaluation.segmentResults.find((item) => item.segment.id === 'proj-02').status, 'false-alarm');
});

test('only the latest annotation on a segment affects the evaluation', () => {
  const caseData = getCaseById('physics-projectile-audit');
  const annotations = [
    annotation(caseData.id, 'proj-02', 'boundary-error', 40, null, 0),
    annotation(caseData.id, 'proj-02', 'unit-mismatch', 40, null, 1),
    annotation(caseData.id, 'proj-03', 'unit-mismatch', 95, null, 2)
  ];
  const evaluation = evaluateCaseAttempt(caseData, annotations);
  assert.equal(evaluation.markedCount, 2);
  assert.equal(evaluation.falsePositives, 1);
  assert.equal(evaluation.correctDetections, 1);
});

test('missed fault ids are exposed in stable order', () => {
  const evaluation = evaluateCaseAttempt(getCaseById('algebra-quadratic-audit'), [
    annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 90)
  ]);
  assert.deepEqual(evaluation.missed, ['quad-04', 'quad-06']);
});

test('perfectly calibrated confidence has zero calibration error', () => {
  const caseData = getCaseById('physics-projectile-audit');
  const evaluation = evaluateCaseAttempt(caseData, [
    annotation(caseData.id, 'proj-03', 'unit-mismatch', 100),
    annotation(caseData.id, 'proj-05', 'logical-leap', 100)
  ]);
  assert.equal(evaluation.calibrationError, 0);
  assert.equal(evaluation.calibrationScore, 100);
});

test('overconfident false alarms produce the minimum calibration score', () => {
  const caseData = getCaseById('physics-projectile-audit');
  const evaluation = evaluateCaseAttempt(caseData, [
    annotation(caseData.id, 'proj-02', 'boundary-error', 100)
  ]);
  assert.equal(evaluation.calibrationError, 100);
  assert.equal(evaluation.calibrationScore, 0);
});

test('calibration cannot be gamed by cancelling opposite confidence mistakes', () => {
  const caseData = getCaseById('physics-projectile-audit');
  const evaluation = evaluateCaseAttempt(caseData, [
    annotation(caseData.id, 'proj-03', 'unit-mismatch', 0),
    annotation(caseData.id, 'proj-02', 'boundary-error', 100)
  ]);
  assert.equal(evaluation.calibrationError, 100);
  assert.equal(evaluation.calibrationScore, 0);
});

test('annotationOutcome reports expected and chosen type names for a correct detection', () => {
  const caseData = getCaseById('physics-projectile-audit');
  const outcome = annotationOutcome(caseData, annotation(caseData.id, 'proj-03', 'unit-mismatch', 92));
  assert.equal(outcome.detectionCorrect, true);
  assert.equal(outcome.typeCorrect, true);
  assert.equal(outcome.expectedTypeName, 'Unit mismatch');
  assert.equal(outcome.chosenTypeName, 'Unit mismatch');
  assert.ok(outcome.correction.score >= 0.8);
});

test('annotationOutcome identifies a clean segment as a false alarm', () => {
  const caseData = getCaseById('physics-projectile-audit');
  const outcome = annotationOutcome(caseData, annotation(caseData.id, 'proj-02', 'logical-leap', 20));
  assert.equal(outcome.detectionCorrect, false);
  assert.equal(outcome.typeCorrect, false);
  assert.equal(outcome.correction, null);
  assert.equal(outcome.expectedTypeName, 'No fault');
});

test('annotationOutcome returns null for missing case or segment evidence', () => {
  const caseData = getCaseById('physics-projectile-audit');
  assert.equal(annotationOutcome(null, null), null);
  assert.equal(annotationOutcome(caseData, { segmentId: 'missing' }), null);
});

test('attemptedCaseIds deduplicates case ids in first-seen order', () => {
  const annotations = [
    annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra'),
    annotation('physics-projectile-audit', 'proj-03', 'unit-mismatch'),
    annotation('algebra-quadratic-audit', 'quad-04', 'sign-algebra')
  ];
  assert.deepEqual(attemptedCaseIds(annotations), ['algebra-quadratic-audit', 'physics-projectile-audit']);
});

test('blind spots count seeded catches, wrong types, false flags, and untested categories in revealed cases', () => {
  const annotations = [
    annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra'),
    annotation('algebra-quadratic-audit', 'quad-04', 'logical-leap'),
    annotation('algebra-quadratic-audit', 'quad-05', 'boundary-error')
  ];
  const spots = computeBlindSpots(REDPEN_CASES, annotations, { 'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z' });
  const sign = spots.find((spot) => spot.id === 'sign-algebra');
  const citation = spots.find((spot) => spot.id === 'citation-hallucination');
  const boundary = spots.find((spot) => spot.id === 'boundary-error');
  assert.equal(sign.seeded, 2);
  assert.equal(sign.caught, 1);
  assert.equal(sign.wrongType, 1);
  assert.equal(boundary.falseFlags, 1);
  assert.equal(citation.untested, true);
});

test('portfolio aggregation pools rates across revealed cases using their natural denominators', () => {
  const annotations = [
    annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 100),
    annotation('physics-projectile-audit', 'proj-03', 'unit-mismatch', 100)
  ];
  const completedCases = {
    'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z',
    'physics-projectile-audit': '2026-01-03T00:00:00.000Z'
  };
  const portfolio = evaluatePortfolio(REDPEN_CASES, annotations, completedCases);
  assert.equal(portfolio.attemptedCases, 2);
  assert.equal(portfolio.revealedCases, 2);
  assert.equal(portfolio.unfinishedCases, 0);
  assert.equal(portfolio.totalSeededFaults, 6);
  assert.equal(portfolio.caughtFaults, 2);
  assert.equal(portfolio.missedFaults, 4);
  assert.equal(portfolio.evaluations.length, 2);
  assert.equal(portfolio.blindSpots.length, 5);
  assert.equal(portfolio.precision, 100);
  assert.equal(portfolio.recall, 33.3);
});

test('portfolio precision and type accuracy use pooled denominators rather than case averages', () => {
  const physics = getCaseById('physics-projectile-audit');
  const annotations = [
    annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 100),
    annotation(physics.id, 'proj-03', 'unit-mismatch', 100),
    annotation(physics.id, 'proj-05', 'unit-mismatch', 100),
    ...physics.segments.filter((segment) => !segment.fault).map((segment, index) => annotation(physics.id, segment.id, 'boundary-error', 40, null, index + 3))
  ];
  const completedCases = {
    'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z',
    'physics-projectile-audit': '2026-01-03T00:00:00.000Z'
  };
  const portfolio = evaluatePortfolio(REDPEN_CASES, annotations, completedCases);
  assert.equal(portfolio.caughtFaults, 3);
  assert.equal(portfolio.precision, 42.9);
  assert.notEqual(portfolio.precision, 66.7);
  assert.equal(portfolio.typeAccuracy, 66.7);
  assert.notEqual(portfolio.typeAccuracy, 75);
});

test('a completed zero-mark grading pass counts as case evidence', () => {
  const completedCases = { 'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z' };
  const portfolio = evaluatePortfolio(REDPEN_CASES, [], completedCases);
  assert.equal(portfolio.attemptedCases, 1);
  assert.equal(portfolio.totalSeededFaults, 3);
  assert.equal(portfolio.caughtFaults, 0);
  assert.equal(portfolio.recall, 0);
  assert.equal(portfolio.overall, 0);
  assert.equal(portfolio.evaluations.length, 1);
  const sign = portfolio.blindSpots.find((spot) => spot.id === 'sign-algebra');
  assert.equal(sign.untested, false);
  assert.equal(sign.seeded, 2);
  assert.equal(sign.caught, 0);
});

test('attemptedCaseIds appends completed cases without duplicating annotated cases', () => {
  const annotations = [annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra')];
  assert.deepEqual(attemptedCaseIds(annotations, {
    'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z',
    'physics-projectile-audit': '2026-01-03T00:00:00.000Z'
  }), ['algebra-quadratic-audit', 'physics-projectile-audit']);
});

test('portfolio with no annotations is an empty but valid unmeasured report', () => {
  const portfolio = evaluatePortfolio(REDPEN_CASES, []);
  assert.equal(portfolio.attemptedCases, 0);
  assert.equal(portfolio.overall, null);
  assert.equal(portfolio.evaluations.length, 0);
  assert.equal(portfolio.blindSpots.every((spot) => spot.untested), true);
});

test('recommendation chooses an unattempted case when no evidence exists', () => {
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, []);
  assert.equal(recommendation.kind, 'new-case');
  assert.equal(recommendation.caseId, REDPEN_CASES[0].id);
});

test('recommendation chooses practice for the weakest measured blind spot', () => {
  const annotations = [annotation('algebra-quadratic-audit', 'quad-03', 'logical-leap')];
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, annotations, { 'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z' });
  assert.equal(recommendation.kind, 'blind-spot');
  assert.equal(recommendation.type, 'sign-algebra');
  assert.ok(recommendation.caseId);
  assert.notEqual(recommendation.caseId, 'algebra-quadratic-audit');
});

test('recommendation avoids completed cases while an unrevealed weak-type case remains', () => {
  const annotations = [annotation('algebra-quadratic-audit', 'quad-03', 'logical-leap')];
  const completedCases = {
    'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z',
    'chemistry-titration-audit': '2026-01-03T00:00:00.000Z',
    'calculus-optimization-audit': '2026-01-04T00:00:00.000Z'
  };
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, annotations, completedCases);
  assert.equal(recommendation.kind, 'blind-spot');
  assert.equal(recommendation.caseId, 'geometry-radians-audit');
});

test('recommendation labels weak-type review when every matching case has revealed answers', () => {
  const annotations = [annotation('algebra-quadratic-audit', 'quad-03', 'logical-leap')];
  const completedCases = {
    'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z',
    'chemistry-titration-audit': '2026-01-03T00:00:00.000Z',
    'calculus-optimization-audit': '2026-01-04T00:00:00.000Z',
    'geometry-radians-audit': '2026-01-05T00:00:00.000Z'
  };
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, annotations, completedCases);
  assert.equal(recommendation.kind, 'review');
  assert.match(recommendation.message, /revealed answers/);
});

test('a completed case with no annotations is not recommended as the same fresh practice case', () => {
  const completedCases = { 'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z' };
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, [], completedCases);
  assert.notEqual(recommendation.caseId, 'algebra-quadratic-audit');
});

test('recommendation falls back to review after every seeded fault is caught in every case', () => {
  let serial = 0;
  const annotations = REDPEN_CASES.flatMap((caseData) => caseData.segments
    .filter((segment) => segment.fault)
    .map((segment) => {
      serial += 1;
      return annotation(caseData.id, segment.id, segment.fault.type, 100, segment.fault.correction, serial);
    }));
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, annotations);
  assert.equal(recommendation.kind, 'review');
  assert.equal(recommendation.caseId, null);
});
