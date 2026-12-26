import test from 'node:test';
import assert from 'node:assert/strict';
import { REDPEN_CASES, getCaseById, getFaultySegments, countFaultsByType, seededFaultSummary } from '../src/cases.js';
import { ERROR_TYPES } from '../src/taxonomy.js';
import {
  caughtFaultLabel,
  evaluateCaseAttempt,
  finishNeedsConfirmation,
  latestLockedAnnotation,
  annotationOutcome,
  computeBlindSpots,
  evaluatePortfolio,
  nextPracticeRecommendation,
  blindSpotCaughtLabel,
  unfinishedCatchLabel,
  unfinishedMarksLabel
} from '../src/scoring.js';
import { blindSpotSummary } from '../src/radar.js';
import { createMemoryStorage, loadProgressFromStorage, saveProgressToStorage, normalizeProgressRecord, REDPEN_STORAGE_KEY } from '../src/storage.js';
import { buildCsvReport, buildJsonReport, buildMarkdownReport } from '../src/exporters.js';

const QUADRATIC = 'algebra-quadratic-audit';
const PHYSICS = 'physics-projectile-audit';
const QUADRATIC_REVEALED = { [QUADRATIC]: '2026-01-02T00:00:00.000Z' };

// Everything a report states that could depend on the answer key of a case.
function answerKeyReport(portfolio) {
  return {
    totalSeededFaults: portfolio.totalSeededFaults,
    caughtFaults: portfolio.caughtFaults,
    missedFaults: portfolio.missedFaults,
    recall: portfolio.recall,
    falseAlarmRate: portfolio.falseAlarmRate,
    overall: portfolio.overall,
    caseScores: portfolio.evaluations.map((evaluation) => ({ caseId: evaluation.caseId, overall: evaluation.overall })),
    unfinished: portfolio.unfinished,
    blindSpots: portfolio.blindSpots.map((spot) => ({
      id: spot.id,
      seeded: spot.seeded,
      caught: spot.caught,
      wrongType: spot.wrongType,
      falseFlags: spot.falseFlags,
      unfinishedCaught: spot.unfinishedCaught,
      catchRate: spot.catchRate,
      blindSpot: spot.blindSpot,
      untested: spot.untested
    }))
  };
}

function annotation(caseId, segmentId, type, confidence = 80, atIndex = 0) {
  const caseData = getCaseById(caseId);
  const segment = caseData.segments.find((item) => item.id === segmentId);
  return {
    id: `${caseId}:${segmentId}:${atIndex}`,
    caseId,
    segmentId,
    type,
    confidence,
    correction: segment.fault ? segment.fault.correction : 'This clean step should be checked against the problem boundary before it is accepted.',
    at: new Date(Date.UTC(2026, 0, 1, 12, 0, atIndex)).toISOString(),
    source: 'student'
  };
}

test('an unrevealed fault summary carries no count and no error type for any case', () => {
  for (const caseData of REDPEN_CASES) {
    const summary = seededFaultSummary(caseData, false);
    const serialized = JSON.stringify(summary);
    assert.equal(summary.revealed, false, caseData.id);
    assert.equal(summary.total, null, caseData.id);
    assert.deepEqual(summary.types, [], caseData.id);
    assert.doesNotMatch(serialized, /\d/, `${caseData.id} leaks a count before reveal`);
    for (const type of ERROR_TYPES) {
      assert.equal(serialized.includes(type.id), false, `${caseData.id} leaks ${type.id} before reveal`);
    }
  }
});

test('a missing case or a false reveal flag never returns answer key facts', () => {
  assert.deepEqual(seededFaultSummary(null, true), { revealed: false, total: null, types: [] });
  assert.deepEqual(seededFaultSummary(getCaseById('algebra-quadratic-audit'), undefined), { revealed: false, total: null, types: [] });
});

test('a revealed fault summary matches the seeded faults of every case', () => {
  for (const caseData of REDPEN_CASES) {
    const summary = seededFaultSummary(caseData, true);
    assert.equal(summary.revealed, true, caseData.id);
    assert.equal(summary.total, getFaultySegments(caseData).length, caseData.id);
    assert.equal(summary.types.reduce((sum, entry) => sum + entry.count, 0), summary.total, caseData.id);
    assert.deepEqual(
      Object.fromEntries(summary.types.map((entry) => [entry.typeId, entry.count])),
      countFaultsByType(caseData),
      caseData.id
    );
    assert.equal(Object.isFrozen(summary), true);
    assert.equal(Object.isFrozen(summary.types), true);
  }
});

test('the caught fault label withholds the seeded total until the case is revealed', () => {
  const caseData = getCaseById('algebra-quadratic-audit');
  const oneCatch = evaluateCaseAttempt(caseData, [annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra')]);
  assert.equal(oneCatch.correctDetections, 1);
  assert.equal(oneCatch.faultCount, 3);
  assert.equal(caughtFaultLabel(oneCatch, false), '1 fault caught');
  assert.equal(caughtFaultLabel(oneCatch, true), '1/3 faults caught');
  const noMarks = evaluateCaseAttempt(caseData, []);
  assert.equal(caughtFaultLabel(noMarks, false), '0 faults caught');
  assert.equal(caughtFaultLabel(noMarks, true), '0/3 faults caught');
  assert.doesNotMatch(caughtFaultLabel(oneCatch, false), /\//);
});

test('finishing asks for confirmation only while the active case has no marks', () => {
  const quadratic = getCaseById('algebra-quadratic-audit');
  const elsewhere = annotation('physics-projectile-audit', 'proj-03', 'unit-mismatch');
  const local = annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra');
  assert.equal(finishNeedsConfirmation(quadratic, []), true);
  assert.equal(finishNeedsConfirmation(quadratic, [elsewhere]), true);
  assert.equal(finishNeedsConfirmation(quadratic, [elsewhere, local]), false);
  assert.equal(finishNeedsConfirmation(quadratic, [local]), false);
  assert.equal(finishNeedsConfirmation(null, [local]), false);
});

test('the latest locked annotation is the most recent mark inside the case', () => {
  const quadratic = getCaseById('algebra-quadratic-audit');
  const older = annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 80, 0);
  const newer = annotation('algebra-quadratic-audit', 'quad-05', 'logical-leap', 70, 5);
  const elsewhere = annotation('physics-projectile-audit', 'proj-03', 'unit-mismatch', 90, 9);
  assert.equal(latestLockedAnnotation(quadratic, []), null);
  assert.equal(latestLockedAnnotation(quadratic, null), null);
  assert.equal(latestLockedAnnotation(null, [newer]), null);
  assert.equal(latestLockedAnnotation(quadratic, [elsewhere]), null);
  assert.equal(latestLockedAnnotation(quadratic, [newer, older, elsewhere]).id, newer.id);
  const undated = { ...older, at: 'not a date' };
  assert.equal(latestLockedAnnotation(quadratic, [undated, newer]).id, newer.id);
  assert.equal(latestLockedAnnotation(quadratic, [undated]).id, undated.id);
});

test('locked feedback is recomputed from an annotation that survived a storage round trip', () => {
  const quadratic = getCaseById('algebra-quadratic-audit');
  const submitted = annotation('algebra-quadratic-audit', 'quad-03', 'sign-algebra', 84, 2);
  const storage = createMemoryStorage();
  const atSubmit = annotationOutcome(quadratic, submitted);
  saveProgressToStorage(storage, { annotations: [submitted] }, REDPEN_STORAGE_KEY);
  const reloaded = loadProgressFromStorage(storage, REDPEN_CASES, REDPEN_STORAGE_KEY);
  const restored = latestLockedAnnotation(quadratic, reloaded.annotations);
  assert.equal(restored.id, submitted.id);
  const afterReload = annotationOutcome(quadratic, restored);
  assert.equal(afterReload.detectionCorrect, true);
  assert.equal(afterReload.typeCorrect, true);
  assert.deepEqual(afterReload.conceptCheck, atSubmit.conceptCheck);
  assert.equal(afterReload.conceptCheck.matchedCount, 2);
  assert.equal(afterReload.conceptCheck.totalCount, 2);
  assert.equal(afterReload.segment.fault.correction, quadratic.segments.find((segment) => segment.id === 'quad-03').fault.correction);
});

test('a false alarm stored before a reload still reports its warning feedback', () => {
  const quadratic = getCaseById('algebra-quadratic-audit');
  const cleanStep = quadratic.segments.find((segment) => !segment.fault);
  const falseAlarm = annotation('algebra-quadratic-audit', cleanStep.id, 'boundary-error', 55, 1);
  const storage = createMemoryStorage();
  saveProgressToStorage(storage, { annotations: [falseAlarm] }, REDPEN_STORAGE_KEY);
  const restored = latestLockedAnnotation(quadratic, loadProgressFromStorage(storage, REDPEN_CASES, REDPEN_STORAGE_KEY).annotations);
  const outcome = annotationOutcome(quadratic, restored);
  assert.equal(outcome.detectionCorrect, false);
  assert.equal(outcome.conceptCheck, null);
  assert.equal(outcome.chosenTypeName, 'Boundary error');
});

test('one correct mark in a case still in progress reports no seeded total and no type mix', () => {
  const portfolio = evaluatePortfolio(REDPEN_CASES, [annotation(QUADRATIC, 'quad-03', 'sign-algebra')]);
  assert.equal(portfolio.attemptedCases, 1);
  assert.equal(portfolio.revealedCases, 0);
  assert.equal(portfolio.unfinishedCases, 1);
  assert.equal(portfolio.totalSeededFaults, 0);
  assert.equal(portfolio.caughtFaults, 0);
  assert.equal(portfolio.missedFaults, 0);
  assert.equal(portfolio.recall, null);
  assert.equal(portfolio.falseAlarmRate, null);
  assert.equal(portfolio.overall, null);
  assert.equal(portfolio.evaluations[0].overall, null);
  assert.deepEqual(portfolio.unfinished, { cases: 1, caught: 1, wrongType: 0, falseFlags: 0 });
  for (const spot of portfolio.blindSpots) {
    assert.equal(spot.seeded, 0, spot.id);
    assert.equal(spot.caught, 0, spot.id);
    assert.equal(spot.wrongType, 0, spot.id);
    assert.equal(spot.falseFlags, 0, spot.id);
    assert.equal(spot.catchRate, 0, spot.id);
    assert.equal(spot.blindSpot, false, spot.id);
    assert.equal(spot.untested, true, spot.id);
  }
  assert.equal(portfolio.blindSpots.find((spot) => spot.id === 'sign-algebra').unfinishedCaught, 1);
  assert.deepEqual(
    portfolio.blindSpots.map((spot) => blindSpotCaughtLabel(spot)),
    ['1 catch in an unfinished case', 'untested', 'untested', 'untested', 'untested', 'untested']
  );
  assert.doesNotMatch(blindSpotSummary(portfolio.blindSpots), /percent/);
  assert.equal(unfinishedCatchLabel(portfolio.unfinished), '1 catch in 1 unfinished case is waiting to be counted.');
  assert.equal(
    unfinishedMarksLabel(portfolio.unfinished),
    'Not counted yet, in 1 unfinished case: 1 catch, 0 wrong-type marks, 0 false flags. They are added when each case is revealed.'
  );
});

test('one wrong mark in a case still in progress leaves recall and false-alarm avoidance unmeasured', () => {
  // As in the case results, a faulty step marked with the wrong type is a catch that also
  // counts as a wrong-type mark.
  const wrongMarks = [
    [annotation(QUADRATIC, 'quad-02', 'boundary-error'), { cases: 1, caught: 0, wrongType: 0, falseFlags: 1 }],
    [annotation(QUADRATIC, 'quad-03', 'logical-leap'), { cases: 1, caught: 1, wrongType: 1, falseFlags: 0 }]
  ];
  for (const [mark, waiting] of wrongMarks) {
    const portfolio = evaluatePortfolio(REDPEN_CASES, [mark]);
    assert.equal(portfolio.totalSeededFaults, 0);
    assert.equal(portfolio.missedFaults, 0);
    // A false alarm must not reveal the clean step count either, because the clean steps and
    // the seeded faults add up to the steps the student can already see.
    assert.equal(portfolio.recall, null);
    assert.equal(portfolio.falseAlarmRate, null);
    assert.equal(portfolio.overall, null);
    assert.equal(portfolio.evaluations[0].overall, null);
    assert.deepEqual(portfolio.unfinished, waiting);
    assert.ok(portfolio.blindSpots.every((spot) => spot.untested && spot.seeded === 0 && spot.unfinishedCaught === 0));
  }
  // The student's own mark stays visible as a count.
  assert.equal(evaluatePortfolio(REDPEN_CASES, [wrongMarks[0][0]]).falsePositives, 1);
});

test('the answer key of a case still in progress changes nothing that is reported', () => {
  const quadratic = getCaseById(QUADRATIC);
  const template = quadratic.segments.find((segment) => segment.id === 'quad-03').fault;
  const reseed = (faultyIds) => ({
    ...quadratic,
    segments: quadratic.segments.map((segment) => ({ ...segment, fault: faultyIds.includes(segment.id) ? template : null }))
  });
  const rebank = (variant) => REDPEN_CASES.map((caseData) => (caseData.id === variant.id ? variant : caseData));
  const keys = [
    ['quad-03'],
    ['quad-03', 'quad-04', 'quad-06'],
    ['quad-03', 'quad-04', 'quad-06', 'quad-02']
  ];
  const catchOnly = [annotation(QUADRATIC, 'quad-03', 'sign-algebra', 80, 0)];
  const falseAlarmOnly = [annotation(QUADRATIC, 'quad-05', 'boundary-error', 80, 1)];
  for (const marks of [catchOnly, falseAlarmOnly, [...catchOnly, ...falseAlarmOnly]]) {
    const reported = keys.map((faultyIds) => answerKeyReport(evaluatePortfolio(rebank(reseed(faultyIds)), marks)));
    assert.deepEqual(reported[1], reported[0]);
    assert.deepEqual(reported[2], reported[0]);
    // The same marks do report the totals once the case is revealed.
    const seededTotals = keys.map((faultyIds) => evaluatePortfolio(rebank(reseed(faultyIds)), marks, QUADRATIC_REVEALED).totalSeededFaults);
    assert.deepEqual(seededTotals, [1, 3, 4]);
  }
});

test('the running overall score is measured from revealed cases only', () => {
  const quadraticCatch = annotation(QUADRATIC, 'quad-03', 'sign-algebra', 90, 0);
  const physicsCatch = annotation(PHYSICS, 'proj-03', 'unit-mismatch', 90, 1);
  const physicsFalseAlarm = annotation(PHYSICS, 'proj-02', 'boundary-error', 40, 2);
  const revealedOnly = evaluatePortfolio(REDPEN_CASES, [quadraticCatch], QUADRATIC_REVEALED);
  const quadraticScore = evaluateCaseAttempt(getCaseById(QUADRATIC), [quadraticCatch]).overall;
  assert.equal(revealedOnly.overall, quadraticScore);

  const mixed = evaluatePortfolio(REDPEN_CASES, [quadraticCatch, physicsCatch, physicsFalseAlarm], QUADRATIC_REVEALED);
  assert.equal(mixed.revealedCases, 1);
  assert.equal(mixed.unfinishedCases, 1);
  assert.equal(mixed.overall, revealedOnly.overall);
  assert.equal(mixed.evaluations.find((evaluation) => evaluation.caseId === QUADRATIC).overall, quadraticScore);
  assert.equal(mixed.evaluations.find((evaluation) => evaluation.caseId === PHYSICS).overall, null);

  const settled = evaluatePortfolio(REDPEN_CASES, [quadraticCatch, physicsCatch, physicsFalseAlarm], {
    ...QUADRATIC_REVEALED,
    [PHYSICS]: '2026-01-03T00:00:00.000Z'
  });
  assert.equal(settled.evaluations.every((evaluation) => evaluation.overall !== null), true);
});

test('the hidden answer key of an unfinished case cannot move a mixed running overall score', () => {
  const physics = getCaseById(PHYSICS);
  const template = physics.segments.find((segment) => segment.id === 'proj-05').fault;
  const reseed = (hiddenFaultyIds) => ({
    ...physics,
    segments: physics.segments.map((segment) => ({
      ...segment,
      fault: segment.id === 'proj-03' ? segment.fault : (hiddenFaultyIds.includes(segment.id) ? template : null)
    }))
  });
  const rebank = (variant) => REDPEN_CASES.map((caseData) => (caseData.id === variant.id ? variant : caseData));
  const keys = [
    ['proj-05', 'proj-07'],
    ['proj-05'],
    ['proj-01', 'proj-05', 'proj-07']
  ];
  const marks = [
    annotation(QUADRATIC, 'quad-03', 'sign-algebra', 90, 0),
    annotation(PHYSICS, 'proj-03', 'unit-mismatch', 90, 1),
    annotation(PHYSICS, 'proj-02', 'boundary-error', 40, 2)
  ];
  const reported = keys.map((faultyIds) => answerKeyReport(evaluatePortfolio(rebank(reseed(faultyIds)), marks, QUADRATIC_REVEALED)));
  assert.deepEqual(reported[1], reported[0]);
  assert.deepEqual(reported[2], reported[0]);
  assert.notEqual(reported[0].overall, null);
  const completed = { ...QUADRATIC_REVEALED, [PHYSICS]: '2026-01-03T00:00:00.000Z' };
  const seededTotals = keys.map((faultyIds) => evaluatePortfolio(rebank(reseed(faultyIds)), marks, completed).totalSeededFaults);
  assert.deepEqual(seededTotals, [6, 5, 7]);
});

test('revealed and unfinished cases are counted separately until the unfinished case is revealed', () => {
  const marks = [
    annotation(QUADRATIC, 'quad-03', 'sign-algebra', 80, 0),
    annotation(PHYSICS, 'proj-03', 'unit-mismatch', 80, 1),
    annotation(PHYSICS, 'proj-02', 'boundary-error', 80, 2)
  ];
  const mixed = evaluatePortfolio(REDPEN_CASES, marks, QUADRATIC_REVEALED);
  assert.equal(mixed.attemptedCases, 2);
  assert.equal(mixed.revealedCases, 1);
  assert.equal(mixed.unfinishedCases, 1);
  assert.equal(mixed.totalSeededFaults, 3);
  assert.equal(mixed.caughtFaults, 1);
  assert.equal(mixed.missedFaults, 2);
  assert.equal(mixed.recall, 33.3);
  assert.equal(mixed.falseAlarmRate, 0);
  assert.equal(mixed.falsePositives, 1);
  assert.deepEqual(mixed.unfinished, { cases: 1, caught: 1, wrongType: 0, falseFlags: 1 });
  const byType = Object.fromEntries(mixed.blindSpots.map((spot) => [spot.id, spot]));
  assert.equal(byType['sign-algebra'].seeded, 2);
  assert.equal(byType['sign-algebra'].caught, 1);
  assert.equal(byType['unit-mismatch'].seeded, 0);
  assert.equal(byType['unit-mismatch'].unfinishedCaught, 1);
  assert.equal(byType['boundary-error'].falseFlags, 0);
  assert.deepEqual(
    mixed.blindSpots.map((spot) => blindSpotCaughtLabel(spot)),
    ['1/2', '1 catch in an unfinished case', '0/1', 'untested', 'untested', 'untested']
  );
  const settled = evaluatePortfolio(REDPEN_CASES, marks, { ...QUADRATIC_REVEALED, [PHYSICS]: '2026-01-03T00:00:00.000Z' });
  assert.equal(settled.unfinishedCases, 0);
  assert.equal(settled.totalSeededFaults, 6);
  assert.equal(settled.caughtFaults, 2);
  assert.equal(settled.missedFaults, 4);
  assert.equal(settled.recall, 33.3);
  assert.equal(settled.falseAlarmRate, 12.5);
  assert.deepEqual(settled.unfinished, { cases: 0, caught: 0, wrongType: 0, falseFlags: 0 });
  assert.equal(settled.blindSpots.find((spot) => spot.id === 'unit-mismatch').unfinishedCaught, 0);
  assert.equal(settled.blindSpots.find((spot) => spot.id === 'boundary-error').falseFlags, 1);
});

test('false alarms and wrong type marks are counted for revealed cases and for unfinished cases apart', () => {
  // Each case holds one catch made with the wrong type and one false alarm on a clean step.
  const marks = [
    annotation(QUADRATIC, 'quad-03', 'logical-leap', 70, 0),
    annotation(QUADRATIC, 'quad-02', 'boundary-error', 40, 1),
    annotation(PHYSICS, 'proj-03', 'boundary-error', 70, 2),
    annotation(PHYSICS, 'proj-02', 'boundary-error', 40, 3)
  ];
  const mixed = evaluatePortfolio(REDPEN_CASES, marks, QUADRATIC_REVEALED);
  assert.equal(mixed.falsePositives, 2);
  assert.equal(mixed.wrongType, 2);
  assert.equal(mixed.revealedFalsePositives, 1);
  assert.equal(mixed.revealedWrongType, 1);
  assert.deepEqual(mixed.unfinished, { cases: 1, caught: 1, wrongType: 1, falseFlags: 1 });
  const settled = evaluatePortfolio(REDPEN_CASES, marks, { ...QUADRATIC_REVEALED, [PHYSICS]: '2026-01-03T00:00:00.000Z' });
  assert.equal(settled.unfinishedCases, 0);
  assert.equal(settled.revealedFalsePositives, 2);
  assert.equal(settled.revealedWrongType, 2);
  assert.deepEqual(settled.unfinished, { cases: 0, caught: 0, wrongType: 0, falseFlags: 0 });
});

test('precision, type accuracy, rubric terms, and confidence calibration still pool unfinished cases', () => {
  const portfolio = evaluatePortfolio(REDPEN_CASES, [
    annotation(QUADRATIC, 'quad-03', 'sign-algebra', 90, 0),
    annotation(PHYSICS, 'proj-02', 'boundary-error', 50, 1)
  ]);
  assert.equal(portfolio.attemptedCases, 2);
  assert.equal(portfolio.unfinishedCases, 2);
  assert.equal(portfolio.precision, 50);
  assert.equal(portfolio.typeAccuracy, 100);
  assert.equal(portfolio.rubricTermsMatched, 2);
  assert.equal(portfolio.rubricTermsTotal, 2);
  // Confidence 90 on a correct mark: (0.9-1)^2 = 0.01. Confidence 50 on a false alarm: (0.5-0)^2 = 0.25.
  // Mean squared error = 0.13, so calibration score = (1 - 0.13) * 100 = 87.
  assert.equal(portfolio.calibrationScore, 87);
});

test('marks waiting in unfinished cases are described with counts alone', () => {
  assert.equal(unfinishedCatchLabel({ cases: 1, caught: 2, wrongType: 0, falseFlags: 0 }), '2 catches in 1 unfinished case are waiting to be counted.');
  assert.equal(unfinishedCatchLabel({ cases: 2, caught: 3, wrongType: 1, falseFlags: 2 }), '3 catches in 2 unfinished cases are waiting to be counted.');
  assert.equal(
    unfinishedMarksLabel({ cases: 2, caught: 1, wrongType: 1, falseFlags: 2 }),
    'Not counted yet, in 2 unfinished cases: 1 catch, 1 wrong-type mark, 2 false flags. They are added when each case is revealed.'
  );
  assert.equal(blindSpotCaughtLabel({ untested: false, caught: 1, seeded: 2, unfinishedCaught: 1 }), '1/2 and 1 catch in an unfinished case');
  assert.equal(blindSpotCaughtLabel({ untested: false, caught: 1, seeded: 2, unfinishedCaught: 3 }), '1/2 and 3 catches in unfinished cases');
  assert.equal(blindSpotCaughtLabel({ untested: false, caught: 1, seeded: 2, unfinishedCaught: 0 }), '1/2');
  assert.equal(blindSpotCaughtLabel({ untested: true, caught: 0, seeded: 0, unfinishedCaught: 0 }), 'untested');
});

test('the recommendation does not read the answer key of a case still in progress', () => {
  const typeNames = ERROR_TYPES.flatMap((type) => [type.shortName, type.name]);
  const inProgress = nextPracticeRecommendation(REDPEN_CASES, [annotation(QUADRATIC, 'quad-03', 'logical-leap')]);
  assert.equal(inProgress.kind, 'new-case');
  for (const name of typeNames) assert.equal(inProgress.message.includes(name), false, name);

  // Citation hallucination has only 1 seeded fault in the revealed case, below the
  // 3-fault blind-spot threshold, so no blind spot is declared and nothing may be
  // said about what the in-progress cases still hold.
  const marks = [
    annotation('writing-crossing-passage-audit', 'civic-01', 'boundary-error', 80, 0),
    annotation('writing-crossing-passage-audit', 'civic-05', 'logical-leap', 80, 3),
    annotation('statistics-sleep-survey-audit', 'stat-03', 'boundary-error', 80, 1),
    annotation('writing-lab-report-audit', 'labwrite-01', 'boundary-error', 80, 2)
  ];
  const recommendation = nextPracticeRecommendation(REDPEN_CASES, marks, { 'writing-crossing-passage-audit': '2026-01-02T00:00:00.000Z' });
  assert.equal(recommendation.kind, 'new-case');
  assert.doesNotMatch(recommendation.message, /uncaught evidence|every case seeding it has revealed/);
  for (const name of typeNames) assert.equal(recommendation.message.includes(name), false, name);
});

test('the JSON export carries no seeded total for a case still in progress', () => {
  const progress = normalizeProgressRecord({ annotations: [annotation(QUADRATIC, 'quad-03', 'sign-algebra')] }, REDPEN_CASES);
  const text = buildJsonReport(REDPEN_CASES, progress, '2026-01-03T00:00:00.000Z');
  const report = JSON.parse(text);
  const summary = report.summary;
  assert.equal(summary.attemptedCases, 1);
  assert.equal(summary.revealedCases, 0);
  assert.equal(summary.unfinishedCases, 1);
  assert.equal(summary.completedCases, 0);
  assert.equal(summary.totalSeededFaults, 0);
  assert.equal(summary.caughtFaults, 0);
  assert.equal(summary.unfinishedCaught, 1);
  assert.equal(summary.falsePositives, 0);
  assert.equal(summary.wrongType, 0);
  assert.equal(summary.unfinishedWrongType, 0);
  assert.equal(summary.unfinishedFalseFlags, 0);
  assert.equal(summary.missedFaults, 0);
  assert.equal(summary.recall, null);
  assert.equal(summary.falseAlarmRate, null);
  assert.equal(summary.overall, null);
  assert.deepEqual(report.unfinished, { cases: 1, caught: 1, wrongType: 0, falseFlags: 0 });
  assert.ok(report.blindSpots.every((spot) => spot.seeded === 0 && spot.caught === 0 && spot.untested));
  assert.equal(report.cases.length, 1);
  assert.equal(report.cases[0].recall, null);
  assert.equal(report.cases[0].falseAlarmRate, null);
  assert.equal(report.cases[0].overall, null);
  assert.equal(report.cases[0].complete, false);
  assert.equal(report.annotations.length, 1);
  assert.doesNotMatch(text, /"(?:totalSeededFaults|missedFaults|caughtFaults|seeded)": [1-9]/);
  assert.doesNotMatch(text, /\d\/\d/);

  const revealed = JSON.parse(buildJsonReport(REDPEN_CASES, { ...progress, completedCases: QUADRATIC_REVEALED }, '2026-01-03T00:00:00.000Z'));
  assert.equal(revealed.summary.totalSeededFaults, 3);
  assert.equal(revealed.summary.missedFaults, 2);
  assert.equal(revealed.summary.recall, 33.3);
  assert.equal(revealed.cases[0].recall, 33.3);
});

test('the JSON export counts false alarms and wrong type marks in revealed cases and lists waiting marks apart', () => {
  const marks = [
    annotation(QUADRATIC, 'quad-03', 'logical-leap', 70, 0),
    annotation(QUADRATIC, 'quad-02', 'boundary-error', 40, 1),
    annotation(PHYSICS, 'proj-03', 'boundary-error', 70, 2),
    annotation(PHYSICS, 'proj-02', 'boundary-error', 40, 3)
  ];
  const progress = normalizeProgressRecord({ annotations: marks, completedCases: QUADRATIC_REVEALED }, REDPEN_CASES);
  const report = JSON.parse(buildJsonReport(REDPEN_CASES, progress, '2026-01-03T00:00:00.000Z'));
  const { summary } = report;
  assert.equal(summary.revealedCases, 1);
  assert.equal(summary.unfinishedCases, 1);
  assert.equal(summary.caughtFaults, 1);
  assert.equal(summary.falsePositives, 1);
  assert.equal(summary.wrongType, 1);
  assert.equal(summary.unfinishedCaught, 1);
  assert.equal(summary.unfinishedWrongType, 1);
  assert.equal(summary.unfinishedFalseFlags, 1);
  assert.deepEqual(report.unfinished, { cases: 1, caught: 1, wrongType: 1, falseFlags: 1 });
  assert.equal(summary.falsePositives + summary.unfinishedFalseFlags, 2);
  assert.equal(summary.wrongType + summary.unfinishedWrongType, 2);
  const settled = JSON.parse(buildJsonReport(REDPEN_CASES, {
    ...progress,
    completedCases: { ...QUADRATIC_REVEALED, [PHYSICS]: '2026-01-03T00:00:00.000Z' }
  }, '2026-01-03T00:00:00.000Z'));
  assert.equal(settled.summary.falsePositives, 2);
  assert.equal(settled.summary.wrongType, 2);
  assert.equal(settled.summary.unfinishedFalseFlags, 0);
  assert.equal(settled.summary.unfinishedWrongType, 0);
});

test('the Markdown export shows no seeded total for a case still in progress', () => {
  const progress = normalizeProgressRecord({ annotations: [annotation(QUADRATIC, 'quad-03', 'sign-algebra')] }, REDPEN_CASES);
  const markdown = buildMarkdownReport(REDPEN_CASES, progress, '2026-01-03T00:00:00.000Z');
  const lines = markdown.split('\n');
  const cells = (row) => row.split('|').map((cell) => cell.trim()).slice(1, -1);
  assert.ok(lines.includes('| Recall | not measured |'));
  assert.ok(lines.includes('| False alarm rate | not measured |'));
  assert.ok(lines.includes('| Error-Catch Calibration | not measured |'));
  const blindSpotHeader = lines.indexOf('| Error type | Caught and typed | Seeded in revealed cases | Catch rate | Wrong type marks | False alarms |');
  assert.notEqual(blindSpotHeader, -1);
  const rows = lines.slice(blindSpotHeader + 2, blindSpotHeader + 8);
  assert.equal(rows.length, 6);
  for (const row of rows) {
    const [type, caught, seeded, catchRate, wrongType, falseFlags] = cells(row);
    assert.equal(seeded, '0', type);
    assert.equal(catchRate, 'not measured', type);
    assert.equal(wrongType, '0', type);
    assert.equal(falseFlags, '0', type);
    assert.doesNotMatch(caught, /\d\/\d/, type);
  }
  assert.ok(rows[0].includes('1 catch in an unfinished case'));
  assert.ok(lines.includes('Not counted yet, in 1 unfinished case: 1 catch, 0 wrong-type marks, 0 false flags. They are added when each case is revealed.'));
  const caseHeader = lines.indexOf('| Case | Score | Precision | Recall | Type accuracy | Rubric terms matched | Pass finished |');
  assert.notEqual(caseHeader, -1);
  const caseCells = cells(lines[caseHeader + 2]);
  assert.equal(caseCells[1], 'not measured');
  assert.equal(caseCells[3], 'not measured');
  assert.doesNotMatch(markdown, /33\.3/);
});

test('the CSV export describes only the marks made and carries no seeded totals', () => {
  const marks = [
    annotation(QUADRATIC, 'quad-03', 'sign-algebra', 80, 0),
    annotation(QUADRATIC, 'quad-02', 'boundary-error', 80, 1)
  ];
  const lines = buildCsvReport(REDPEN_CASES, marks, {}).trimEnd().split('\n');
  assert.equal(lines.length, 3);
  assert.doesNotMatch(lines[0], /seeded|total|recall|faults/i);
  for (const line of lines.slice(1)) assert.match(line, /^annotation,algebra-quadratic-audit,/);
  // Each row repeats only the feedback that was already given for that mark.
  assert.match(lines[1], /,correct detection,correct type,/);
  assert.match(lines[2], /,false alarm,not applicable,/);
});

test('a clean case still in progress looks the same as any other unmarked or marked case', () => {
  const CLEAN = 'probability-screening-audit';
  const mark = [annotation(CLEAN, 'screen-05', 'logical-leap', 80, 0)];
  const portfolio = evaluatePortfolio(REDPEN_CASES, mark);
  const other = evaluatePortfolio(REDPEN_CASES, [annotation(PHYSICS, 'proj-02', 'logical-leap', 80, 0)]);
  const strip = (report) => ({ ...report, caseScores: report.caseScores.map((row) => row.overall) });
  assert.deepEqual(strip(answerKeyReport(portfolio)), strip(answerKeyReport(other)));
  assert.equal(finishNeedsConfirmation(getCaseById(CLEAN), []), true);
});

test('stored marks for a case whose answer key changed are dropped instead of rescored', () => {
  const stored = {
    annotations: [{ ...annotation(QUADRATIC, 'quad-03', 'sign-algebra') }, { ...annotation(QUADRATIC, 'quad-03', 'sign-algebra'), caseId: 'calculus-optimization-audit', segmentId: 'opt-04' }],
    completedCases: { 'calculus-optimization-audit': '2026-01-02T00:00:00.000Z', ...QUADRATIC_REVEALED }
  };
  const progress = normalizeProgressRecord(stored, REDPEN_CASES);
  assert.deepEqual(progress.annotations.map((item) => item.caseId), [QUADRATIC]);
  assert.deepEqual(Object.keys(progress.completedCases), [QUADRATIC]);
});
