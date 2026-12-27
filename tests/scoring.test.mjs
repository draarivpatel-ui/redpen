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
  annotationOutcome,
  headlineScore01,
  HEADLINE_WEIGHTS,
  caughtFaultLabel,
  countLabel,
  orderedCompletedCaseIds,
  computeMasteryTrajectory,
  formatDeltaPoints,
  calibrationFeedback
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

test('clampConfidence rounds finite values into the fifty to one hundred range', () => {
  assert.equal(clampConfidence(88.4), 88);
  assert.equal(clampConfidence(-20), 50);
  assert.equal(clampConfidence(0), 50);
  assert.equal(clampConfidence(49), 50);
  assert.equal(clampConfidence(50), 50);
  assert.equal(clampConfidence(130), 100);
  assert.equal(clampConfidence('72'), 72);
});

test('clampConfidence uses the neutral fallback for nonnumeric input', () => {
  assert.equal(clampConfidence('not a number'), 60);
  assert.equal(clampConfidence(undefined), 60);
});

test('clampConfidence enforces the 50 floor so sub-50 values cannot reach scoring', () => {
  for (const value of [-100, -1, 0, 1, 25, 49, 49.9]) {
    assert.equal(clampConfidence(value), 50, `clampConfidence(${value}) should be 50`);
  }
  for (const value of [50, 51, 75, 99, 100, 101, 200]) {
    assert.ok(clampConfidence(value) >= 50 && clampConfidence(value) <= 100, `clampConfidence(${value}) out of domain`);
  }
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
  assert.equal(evaluation.calibrationScore, 100);
  // F1-gated: 0.8 x (0.5 + 0.3 x 1 + 0.2 x 1) = 0.8 x 1.0
  assert.equal(evaluation.overall, 80);
});

test('one careful catch cannot dominate the overall score when two faults are missed', () => {
  const caseData = getCaseById('algebra-quadratic-audit');
  const evaluation = evaluateCaseAttempt(caseData, [
    annotation(caseData.id, 'quad-03', 'sign-algebra', 100, null, 0)
  ]);
  assert.equal(evaluation.recall, 33.3);
  // F1-gated: 0.5 x (0.5 + 0.3 x 1 + 0.2 x 1) = 0.5 x 1.0
  assert.equal(evaluation.overall, 50);
});

test('catching every fault with correct type and full confidence yields a perfect overall score', () => {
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
    annotation(caseData.id, 'proj-02', 'boundary-error', 50)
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
    annotation(caseData.id, 'proj-02', 'boundary-error', 50, null, 0),
    annotation(caseData.id, 'proj-02', 'unit-mismatch', 50, null, 1),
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
  // Underconfident correct mark at the 50 floor: (0.5-1)^2 = 0.25.
  // Overconfident false alarm at 100: (1-0)^2 = 1.0.
  // Squared errors add rather than cancel: mean = 0.625.
  const evaluation = evaluateCaseAttempt(caseData, [
    annotation(caseData.id, 'proj-03', 'unit-mismatch', 50),
    annotation(caseData.id, 'proj-02', 'boundary-error', 100)
  ]);
  assert.equal(evaluation.calibrationError, 62.5);
  assert.equal(evaluation.calibrationScore, 37.5);
});

test('annotationOutcome reports expected and chosen type names for a correct detection', () => {
  const caseData = getCaseById('physics-projectile-audit');
  const outcome = annotationOutcome(caseData, annotation(caseData.id, 'proj-03', 'unit-mismatch', 92));
  assert.equal(outcome.detectionCorrect, true);
  assert.equal(outcome.typeCorrect, true);
  assert.equal(outcome.expectedTypeName, 'Unit mismatch');
  assert.equal(outcome.chosenTypeName, 'Unit mismatch');
  assert.equal(outcome.typeIsPrimary, true);
  assert.equal(outcome.conceptCheck.matchedCount, 2);
});

test('annotationOutcome identifies a clean segment as a false alarm', () => {
  const caseData = getCaseById('physics-projectile-audit');
  const outcome = annotationOutcome(caseData, annotation(caseData.id, 'proj-02', 'logical-leap', 50));
  assert.equal(outcome.detectionCorrect, false);
  assert.equal(outcome.typeCorrect, false);
  assert.equal(outcome.conceptCheck, null);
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
  assert.equal(portfolio.blindSpots.length, 6);
  assert.equal(portfolio.precision, 100);
  assert.equal(portfolio.recall, 33.3);
});

test('portfolio precision and type accuracy use pooled denominators rather than case averages', () => {
  const physics = getCaseById('physics-projectile-audit');
  const annotations = [
    annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 100),
    annotation(physics.id, 'proj-03', 'unit-mismatch', 100),
    annotation(physics.id, 'proj-05', 'unit-mismatch', 100),
    ...physics.segments.filter((segment) => !segment.fault).map((segment, index) => annotation(physics.id, segment.id, 'boundary-error', 50, null, index + 3))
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
  // A blind spot now needs at least 3 seeded faults of one type across revealed cases.
  // Reveal enough cases to accumulate 3 sign-algebra faults, then miss them all.
  const annotations = [
    annotation('algebra-quadratic-audit', 'quad-03', 'logical-leap'),
    annotation('chemistry-titration-audit', 'tit-05', 'logical-leap')
  ];
  const completedCases = {
    'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z',
    'chemistry-titration-audit': '2026-01-03T00:00:00.000Z',
    'cs-positive-sum-audit': '2026-01-04T00:00:00.000Z'
  };
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, annotations, completedCases);
  assert.equal(recommendation.kind, 'blind-spot');
  assert.equal(recommendation.type, 'sign-algebra');
  assert.ok(recommendation.caseId);
  assert.notEqual(recommendation.caseId, 'algebra-quadratic-audit');
});

test('a category with fewer than three seeded faults is not labeled a blind spot', () => {
  // Two seeded sign-algebra faults in one revealed case is not enough evidence
  // to call the category a blind spot.
  const annotations = [annotation('algebra-quadratic-audit', 'quad-03', 'logical-leap')];
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, annotations, { 'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z' });
  assert.equal(recommendation.kind, 'new-case');
});

test('recommendation chooses the next unopened case independently of its faults', () => {
  const annotations = [annotation('algebra-quadratic-audit', 'quad-03', 'logical-leap')];
  const completedCases = {
    'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z',
    'chemistry-titration-audit': '2026-01-03T00:00:00.000Z',
    'calculus-rectangle-audit': '2026-01-04T00:00:00.000Z'
  };
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, annotations, completedCases);
  assert.equal(recommendation.kind, 'blind-spot');
  assert.equal(recommendation.caseId, 'physics-projectile-audit');
  const hidden = REDPEN_CASES.map((item) => completedCases[item.id] ? item : { ...item, segments: [] });
  assert.deepEqual(nextPracticeRecommendation(hidden, annotations, completedCases), recommendation);
});

test('recommendation offers targeted review once all cases are revealed', () => {
  const annotations = [annotation('algebra-quadratic-audit', 'quad-03', 'logical-leap')];
  const completedCases = Object.fromEntries(REDPEN_CASES.map(({ id }) => [id, '2026-01-05T00:00:00.000Z']));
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
  const cleanCases = Object.fromEntries(REDPEN_CASES
    .filter((caseData) => caseData.segments.every((segment) => !segment.fault))
    .map((caseData) => [caseData.id, '2026-01-02T00:00:00.000Z']));
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, annotations, cleanCases);
  assert.equal(recommendation.kind, 'review');
  assert.equal(recommendation.caseId, null);
});

const REVEALED = '2026-01-02T00:00:00.000Z';
const CLEAN_CASE = 'probability-screening-audit';

function markEveryFault(caseData, correctionFor) {
  return caseData.segments.filter((segment) => segment.fault).map((segment, index) => (
    annotation(caseData.id, segment.id, segment.fault.type, 90, correctionFor(segment), index)
  ));
}

test('a wrong repair full of rubric keywords never changes the headline score', () => {
  const buzzwords = (segment) => `This is wrong on purpose: ${segment.fault.concepts.map((concept) => concept.synonyms[0]).join(', ')}, so the step was right all along.`;
  const texts = [buzzwords, (segment) => segment.fault.correction, () => 'zzz zzz zzz zzz', () => ''];
  for (const caseData of REDPEN_CASES.filter((item) => item.segments.some((segment) => segment.fault))) {
    const completed = { [caseData.id]: REVEALED };
    const marks = texts.map((correctionFor) => markEveryFault(caseData, correctionFor));
    // The empty string falls back to the reference repair in the helper, so clear it here.
    marks[3] = marks[3].map((item) => ({ ...item, correction: '' }));
    const caseScores = marks.map((list) => evaluateCaseAttempt(caseData, list).overall);
    const portfolioScores = marks.map((list) => evaluatePortfolio(REDPEN_CASES, list, completed).overall);
    assert.equal(new Set([...caseScores, ...portfolioScores]).size, 1, `${caseData.id} ${JSON.stringify({ caseScores, portfolioScores })}`);
    // The checklist does see the difference, so the texts really are different evidence.
    const matched = marks.map((list) => evaluateCaseAttempt(caseData, list).rubricTermsMatched);
    assert.equal(matched[0], evaluateCaseAttempt(caseData, marks[0]).rubricTermsTotal, caseData.id);
    assert.equal(matched[2], 0, caseData.id);
    assert.equal(matched[3], 0, caseData.id);
  }
});

test('rubric keywords cannot rescue a wrong type, a missed fault, or a false alarm', () => {
  const caseData = getCaseById('algebra-quadratic-audit');
  const keywordStuffed = caseData.segments.filter((segment) => segment.fault).flatMap((segment) => segment.fault.concepts.map((concept) => concept.synonyms[0])).join(' ');
  const weakMarks = (text) => [
    annotation(caseData.id, 'quad-03', 'unit-mismatch', 90, text, 0),
    annotation(caseData.id, 'quad-02', 'boundary-error', 90, text, 1)
  ];
  const stuffed = evaluateCaseAttempt(caseData, weakMarks(keywordStuffed));
  const plain = evaluateCaseAttempt(caseData, weakMarks('zzz zzz zzz zzz'));
  assert.equal(stuffed.overall, plain.overall);
  assert.ok(stuffed.overall < 30, `overall ${stuffed.overall}`);
});

test('headline weights cover detection, type, and calibration and add up to one', () => {
  assert.deepEqual(Object.keys(HEADLINE_WEIGHTS), ['detection', 'type', 'calibration']);
  assert.equal(Math.round(Object.values(HEADLINE_WEIGHTS).reduce((sum, weight) => sum + weight, 0) * 1000), 1000);
});

test('marks that catch nothing earn nothing, whatever confidence they carry', () => {
  const caseData = getCaseById('physics-projectile-audit');
  for (const confidence of [50, 75, 100]) {
    assert.equal(evaluateCaseAttempt(caseData, [annotation(caseData.id, 'proj-02', 'boundary-error', confidence)]).overall, 0);
  }
});

test('leaving a clean case unmarked is the perfect answer and leaving a faulty case unmarked is zero', () => {
  const clean = evaluateCaseAttempt(getCaseById(CLEAN_CASE), []);
  assert.equal(clean.faultCount, 0);
  assert.equal(clean.overall, 100);
  assert.equal(clean.recall, null);
  assert.equal(clean.precision, null);
  assert.equal(clean.typeAccuracy, null);
  assert.equal(clean.calibrationScore, null);
  assert.equal(clean.falseAlarmRate, 0);
  assert.equal(caughtFaultLabel(clean, true), 'No seeded faults');
  assert.equal(caughtFaultLabel(clean, false), '0 faults caught');
  assert.equal(evaluatePortfolio(REDPEN_CASES, [], { [CLEAN_CASE]: REVEALED }).overall, 100);
  assert.equal(evaluateCaseAttempt(getCaseById('algebra-quadratic-audit'), []).overall, 0);
});

test('every false alarm in a clean case lowers its score, down to zero', () => {
  const caseData = getCaseById(CLEAN_CASE);
  const marks = caseData.segments.map((segment, index) => annotation(CLEAN_CASE, segment.id, 'logical-leap', 100, null, index));
  const scores = marks.map((_, index) => evaluateCaseAttempt(caseData, marks.slice(0, index)).overall);
  scores.push(evaluateCaseAttempt(caseData, marks).overall);
  for (let index = 1; index < scores.length; index += 1) assert.ok(scores[index] < scores[index - 1], JSON.stringify(scores));
  assert.equal(scores[0], 100);
  // One of seven clean steps flagged at full confidence: (6/7) x 0.8.
  assert.equal(scores[1], 68.6);
  assert.equal(scores.at(-1), 0);
});

test('a false alarm in a clean case lowers a pooled score and a restrained pass leaves it alone', () => {
  const algebra = markEveryFault(getCaseById('algebra-quadratic-audit'), (segment) => segment.fault.correction);
  const completed = { 'algebra-quadratic-audit': REVEALED };
  const alone = evaluatePortfolio(REDPEN_CASES, algebra, completed);
  const restrained = evaluatePortfolio(REDPEN_CASES, algebra, { ...completed, [CLEAN_CASE]: REVEALED });
  const alarmed = evaluatePortfolio(REDPEN_CASES, [...algebra, annotation(CLEAN_CASE, 'screen-05', 'logical-leap', 90)], { ...completed, [CLEAN_CASE]: REVEALED });
  assert.equal(restrained.overall, alone.overall);
  assert.ok(alarmed.overall < alone.overall);
});

test('case and portfolio scores share one formula', () => {
  const caseData = getCaseById('statistics-sleep-survey-audit');
  const marks = markEveryFault(caseData, (segment) => segment.fault.correction).slice(0, 3);
  assert.equal(evaluatePortfolio(REDPEN_CASES, marks, { [caseData.id]: REVEALED }).overall, evaluateCaseAttempt(caseData, marks).overall);
  assert.equal(headlineScore01({ faults: 4, clean: 3, marks: 4, caught: 4, typeCorrect: 4, falsePositives: 0, calibrationSquaredError: 0 }), 1);
});

test('an accepted secondary type earns the same credit as the primary type everywhere', () => {
  const caseData = getCaseById('geometry-radians-audit');
  const completed = { [caseData.id]: REVEALED };
  for (const [segmentId, primary, secondary] of [['geom-04', 'conceptual-confusion', 'sign-algebra'], ['geom-06', 'boundary-error', 'logical-leap']]) {
    const first = annotation(caseData.id, segmentId, primary, 90);
    const second = annotation(caseData.id, segmentId, secondary, 90);
    const wrong = annotation(caseData.id, segmentId, 'citation-hallucination', 90);
    assert.equal(evaluateCaseAttempt(caseData, [second]).overall, evaluateCaseAttempt(caseData, [first]).overall);
    assert.equal(evaluateCaseAttempt(caseData, [second]).typeAccuracy, 100);
    assert.equal(evaluateCaseAttempt(caseData, [second]).wrongType, 0);
    assert.equal(evaluateCaseAttempt(caseData, [second]).segmentResults.find((item) => item.segment.id === segmentId).status, 'correct');
    assert.ok(evaluateCaseAttempt(caseData, [wrong]).overall < evaluateCaseAttempt(caseData, [first]).overall);
    const outcome = annotationOutcome(caseData, second);
    assert.equal(outcome.typeCorrect, true);
    assert.equal(outcome.typeIsPrimary, false);
    // The catch is credited to the primary row, before and after the reveal.
    const row = (revealed) => computeBlindSpots(REDPEN_CASES, [second], revealed).find((spot) => spot.id === primary);
    assert.equal(row(completed).caught, 1);
    assert.equal(row(completed).wrongType, 0);
    assert.equal(row({}).unfinishedCaught, 1);
  }
});

test('countLabel uses the singular for exactly one', () => {
  assert.equal(countLabel(1, 'false alarm', 'false alarms'), '1 false alarm');
  assert.equal(countLabel(0, 'false alarm', 'false alarms'), '0 false alarms');
  assert.equal(countLabel(2, 'false alarm', 'false alarms'), '2 false alarms');
});

test('mastery trajectory with zero completed cases stays unmeasured and ignores unfinished marks', () => {
  const marks = [annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 90, null, 0)];
  const trajectory = computeMasteryTrajectory(REDPEN_CASES, marks, {}, []);
  assert.equal(trajectory.ready, false);
  assert.equal(trajectory.completedCount, 0);
  assert.equal(trajectory.direction, 'unmeasured');
  assert.equal(trajectory.overallDelta, null);
  assert.equal(trajectory.catchRateDelta, null);
  assert.equal(trajectory.calibrationDelta, null);
  assert.deepEqual(trajectory.history, []);
  assert.equal(trajectory.strongestCategory, null);
  assert.equal(trajectory.weakestCategory, null);
  assert.equal(formatDeltaPoints(null), 'Not measured');
});

test('mastery trajectory with one completed case records a baseline without deltas', () => {
  const marks = [annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 100, null, 0)];
  const completed = { 'algebra-quadratic-audit': '2026-01-02T00:00:00.000Z' };
  const trajectory = computeMasteryTrajectory(REDPEN_CASES, marks, completed, ['algebra-quadratic-audit']);
  assert.equal(trajectory.ready, false);
  assert.equal(trajectory.completedCount, 1);
  assert.equal(trajectory.direction, 'baseline');
  assert.equal(trajectory.overallDelta, null);
  assert.equal(trajectory.catchRateDelta, null);
  assert.equal(trajectory.calibrationDelta, null);
  assert.equal(trajectory.firstCase.caseId, 'algebra-quadratic-audit');
  assert.equal(trajectory.latestCase.caseId, 'algebra-quadratic-audit');
  assert.match(trajectory.summary, /Baseline set/);
});

test('mastery trajectory computes signed deltas and strongest and weakest categories across two or more cases', () => {
  const algebra = getCaseById('algebra-quadratic-audit');
  const physics = getCaseById('physics-projectile-audit');
  const marks = [
    annotation(algebra.id, 'quad-03', 'sign-algebra', 60, null, 0),
    ...physics.segments.filter((segment) => segment.fault).map((segment, index) => (
      annotation(physics.id, segment.id, segment.fault.type, 100, segment.fault.correction, index + 1)
    ))
  ];
  const completed = {
    [physics.id]: '2026-01-03T00:00:00.000Z',
    [algebra.id]: '2026-01-02T00:00:00.000Z'
  };
  assert.deepEqual(orderedCompletedCaseIds(REDPEN_CASES, completed), [algebra.id, physics.id]);
  const trajectory = computeMasteryTrajectory(REDPEN_CASES, marks, completed);
  assert.equal(trajectory.ready, true);
  assert.equal(trajectory.completedCount, 2);
  assert.equal(trajectory.firstCase.caseId, algebra.id);
  assert.equal(trajectory.latestCase.caseId, physics.id);
  assert.equal(trajectory.direction, 'improved');
  assert.ok(trajectory.overallDelta > 0);
  assert.equal(trajectory.catchRateDelta, 66.7);
  assert.equal(trajectory.calibrationDelta, 16);
  assert.equal(trajectory.strongestCategory.catchPercent, 100);
  assert.equal(trajectory.weakestCategory.id, 'logical-leap');
  assert.equal(trajectory.weakestCategory.catchPercent, 0);
  assert.equal(formatDeltaPoints(trajectory.catchRateDelta), '+66.7 pts');
  assert.equal(formatDeltaPoints(-4.5), '-4.5 pts');
  assert.equal(formatDeltaPoints(0), '0 pts');
});

test('mastery trajectory handles a zero-fault clean case without distorting catch-rate deltas', () => {
  const algebra = getCaseById('algebra-quadratic-audit');
  const physics = getCaseById('physics-projectile-audit');
  const marks = [
    annotation(algebra.id, 'quad-03', 'sign-algebra', 100, null, 0)
  ];
  const twoCaseCompleted = {
    [algebra.id]: '2026-01-02T00:00:00.000Z',
    [CLEAN_CASE]: '2026-01-03T00:00:00.000Z'
  };
  const withCleanOnly = computeMasteryTrajectory(REDPEN_CASES, marks, twoCaseCompleted, [algebra.id, CLEAN_CASE]);
  assert.equal(withCleanOnly.ready, true);
  assert.equal(withCleanOnly.completedCount, 2);
  assert.equal(withCleanOnly.cleanCasesCount, 1);
  assert.equal(withCleanOnly.latestCase.isCleanCase, true);
  assert.equal(withCleanOnly.latestCase.overall, 100);
  // Clean cases are excluded from the score delta, so one faulty case alone gives no delta.
  assert.equal(withCleanOnly.overallDelta, null);
  assert.equal(withCleanOnly.catchRateDelta, null);
  assert.equal(withCleanOnly.calibrationDelta, null);
  assert.match(withCleanOnly.summary, /clean case|score change/i);

  const threeCaseMarks = [
    ...marks,
    ...physics.segments.filter((segment) => segment.fault).map((segment, index) => (
      annotation(physics.id, segment.id, segment.fault.type, 100, segment.fault.correction, index + 2)
    ))
  ];
  const threeCaseCompleted = {
    ...twoCaseCompleted,
    [physics.id]: '2026-01-04T00:00:00.000Z'
  };
  const acrossThree = computeMasteryTrajectory(REDPEN_CASES, threeCaseMarks, threeCaseCompleted, [algebra.id, CLEAN_CASE, physics.id]);
  assert.equal(acrossThree.completedCount, 3);
  assert.equal(acrossThree.cleanCasesCount, 1);
  assert.equal(acrossThree.history[1].isCleanCase, true);
  // Two faulty cases (algebra and physics) produce a delta; the clean case is skipped.
  assert.equal(acrossThree.overallDelta, 50);
  assert.equal(acrossThree.catchRateDelta, 66.7);
  assert.equal(acrossThree.calibrationDelta, 0);
});

test('anti-gaming: mark-all scores strictly below one careful catch across all 10 cases and all 51 confidence settings', () => {
  // Exhaustive anti-gaming regression. For every case in the bank, marking every step with
  // any single fixed error type at any of the 51 valid integer confidence settings (50 through
  // 100 inclusive) must score strictly below catching even one true fault cleanly (correct type,
  // confidence 100, zero false alarms). That is 10 cases x 6 types x 51 settings = 3,060
  // fixed-type trials. The clean case is checked separately: mark-all must score below leaving
  // it unmarked. The exact measured ceiling across all trials is 31.9, reached on the statistics
  // and computer science cases at 57 percent confidence, strictly below the 40.0 that one
  // careful catch earns on those cases.
  const ERROR_TYPE_IDS = ['sign-algebra', 'unit-mismatch', 'logical-leap', 'citation-hallucination', 'boundary-error', 'conceptual-confusion'];
  const CONFIDENCE_LEVELS = Array.from({ length: 51 }, (_, index) => 50 + index);
  let measuredCeiling = 0;
  let ceilingCaseId = null;
  let ceilingConfidence = null;

  for (const caseData of REDPEN_CASES) {
    const faultySegments = caseData.segments.filter((segment) => segment.fault);

    if (faultySegments.length === 0) {
      // Clean case: mark-all must score below the perfect restrained pass (no marks = 100).
      for (const type of ERROR_TYPE_IDS) {
        for (const confidence of CONFIDENCE_LEVELS) {
          const markAll = caseData.segments.map((segment, index) => (
            annotation(caseData.id, segment.id, type, confidence, null, index)
          ));
          const markAllScore = evaluateCaseAttempt(caseData, markAll).overall;
          const restrainedScore = evaluateCaseAttempt(caseData, []).overall;
          assert.ok(
            markAllScore < restrainedScore,
            `${caseData.id}: mark-all(${type}@${confidence})=${markAllScore} should be below restrained=${restrainedScore}`
          );
        }
      }
      continue;
    }

    // Faulty case: one careful catch with correct type at full confidence.
    const firstFault = faultySegments[0];
    const careful = [annotation(caseData.id, firstFault.id, firstFault.fault.type, 100, firstFault.fault.correction, 0)];
    const carefulScore = evaluateCaseAttempt(caseData, careful).overall;

    for (const type of ERROR_TYPE_IDS) {
      for (const confidence of CONFIDENCE_LEVELS) {
        const markAll = caseData.segments.map((segment, index) => (
          annotation(caseData.id, segment.id, type, confidence, null, index)
        ));
        const markAllScore = evaluateCaseAttempt(caseData, markAll).overall;
        assert.ok(
          markAllScore < carefulScore,
          `${caseData.id}: mark-all(${type}@${confidence})=${markAllScore} should be below careful-1-catch=${carefulScore}`
        );
        if (markAllScore > measuredCeiling) {
          measuredCeiling = markAllScore;
          ceilingCaseId = caseData.id;
          ceilingConfidence = confidence;
        }
      }
    }
  }

  // The exact measured ceiling across all 3,060 fixed-type trials is 31.9, reached on the
  // statistics-sleep-survey-audit and cs-positive-sum-audit cases. The confidence plateau spans
  // 55 through 59; 57 is the representative setting cited in the documentation. One careful
  // catch on either of those cases earns 40.0, so the ceiling stays strictly below it.
  assert.equal(measuredCeiling, 31.9, `expected ceiling 31.9, measured ${measuredCeiling} on ${ceilingCaseId}@${ceilingConfidence}`);
  assert.ok(
    ['statistics-sleep-survey-audit', 'cs-positive-sum-audit'].includes(ceilingCaseId),
    `ceiling should be on survey or CS case, got ${ceilingCaseId}`
  );
  const ceilingCase = getCaseById(ceilingCaseId);
  const ceilingFault = ceilingCase.segments.find((segment) => segment.fault);
  const ceilingCareful = evaluateCaseAttempt(ceilingCase, [
    annotation(ceilingCase.id, ceilingFault.id, ceilingFault.fault.type, 100, ceilingFault.fault.correction, 0)
  ]).overall;
  assert.equal(ceilingCareful, 40, `one careful catch on ${ceilingCaseId} should earn 40.0, got ${ceilingCareful}`);
  assert.ok(measuredCeiling < ceilingCareful, `ceiling ${measuredCeiling} must be strictly below careful ${ceilingCareful}`);
});

test('anti-gaming: mark-all portfolio score stays below careful portfolio across all faulty cases', () => {
  // Portfolio-level check: pooling all faulty cases, a mark-everything strategy with the best
  // single type at minimum confidence must still score below one careful catch per case.
  const ERROR_TYPE_IDS = ['sign-algebra', 'unit-mismatch', 'logical-leap', 'citation-hallucination', 'boundary-error', 'conceptual-confusion'];
  const faultyCases = REDPEN_CASES.filter((item) => item.segments.some((segment) => segment.fault));
  const completedAll = Object.fromEntries(faultyCases.map((item) => [item.id, '2026-01-02T00:00:00.000Z']));

  const portfolioCareful = faultyCases.map((item) => {
    const fault = item.segments.find((segment) => segment.fault);
    return annotation(item.id, fault.id, fault.fault.type, 100, fault.fault.correction, 0);
  });
  const carefulPortfolioScore = evaluatePortfolio(REDPEN_CASES, portfolioCareful, completedAll).overall;

  for (const type of ERROR_TYPE_IDS) {
    const portfolioMarkAll = faultyCases.flatMap((item) => item.segments.map((segment, index) => (
      annotation(item.id, segment.id, type, 50, null, index)
    )));
    const markAllPortfolioScore = evaluatePortfolio(REDPEN_CASES, portfolioMarkAll, completedAll).overall;
    assert.ok(
      markAllPortfolioScore < carefulPortfolioScore,
      `portfolio mark-all(${type}@50)=${markAllPortfolioScore} should be below careful=${carefulPortfolioScore}`
    );
  }
});

test('calibration feedback reports signed gap once five marks are graded', () => {
  const physics = getCaseById('physics-projectile-audit');
  // Fewer than 5 marks: no feedback.
  assert.equal(calibrationFeedback([], REDPEN_CASES), null);
  assert.equal(calibrationFeedback([
    annotation(physics.id, 'proj-03', 'unit-mismatch', 90, null, 0)
  ], REDPEN_CASES), null);

  // 5 marks: 3 correct at 90%, 2 false alarms at 90%. Mean confidence 90, accuracy 60.
  const marks = [
    annotation(physics.id, 'proj-03', 'unit-mismatch', 90, null, 0),
    annotation(physics.id, 'proj-05', 'conceptual-confusion', 90, null, 1),
    annotation(physics.id, 'proj-07', 'boundary-error', 90, null, 2),
    annotation(physics.id, 'proj-01', 'boundary-error', 90, null, 3),
    annotation(physics.id, 'proj-02', 'boundary-error', 90, null, 4)
  ];
  const feedback = calibrationFeedback(marks, REDPEN_CASES);
  assert.ok(feedback);
  assert.equal(feedback.meanConfidence, 90);
  assert.equal(feedback.accuracy, 60);
  assert.equal(feedback.gap, 30);
  assert.match(feedback.message, /overconfident by 30 points/);
  assert.match(feedback.message, /90% sure/);
  assert.match(feedback.message, /60% of the time/);
});

test('calibration feedback reports underconfident and matched-confidence verdicts', () => {
  const physics = getCaseById('physics-projectile-audit');
  // Underconfident: 5 correct marks at 50% confidence. Mean 50, accuracy 100, gap -50.
  const under = [
    annotation(physics.id, 'proj-03', 'unit-mismatch', 50, null, 0),
    annotation(physics.id, 'proj-05', 'conceptual-confusion', 50, null, 1),
    annotation(physics.id, 'proj-07', 'boundary-error', 50, null, 2),
    annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 50, null, 3),
    annotation('algebra-quadratic-audit', 'quad-04', 'sign-algebra', 50, null, 4)
  ];
  const underFeedback = calibrationFeedback(under, REDPEN_CASES);
  assert.equal(underFeedback.gap, -50);
  assert.match(underFeedback.message, /underconfident by 50 points/);

  // Matched: 3 correct out of 5 at 60% confidence. Mean 60, accuracy 60, gap 0.
  const matched = [
    annotation(physics.id, 'proj-03', 'unit-mismatch', 60, null, 0),
    annotation(physics.id, 'proj-05', 'conceptual-confusion', 60, null, 1),
    annotation(physics.id, 'proj-07', 'boundary-error', 60, null, 2),
    annotation(physics.id, 'proj-01', 'boundary-error', 60, null, 3),
    annotation(physics.id, 'proj-04', 'boundary-error', 60, null, 4)
  ];
  const matchedFeedback = calibrationFeedback(matched, REDPEN_CASES);
  assert.equal(matchedFeedback.gap, 0);
  assert.match(matchedFeedback.message, /Average confidence matched your hit rate/);
  assert.ok(!/well calibrated/.test(matchedFeedback.message), 'overstating wording must be gone');
});
