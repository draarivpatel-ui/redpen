import test from 'node:test';
import assert from 'node:assert/strict';
import { REDPEN_CASES, getCaseById, getFaultySegments, countFaultsByType, seededFaultSummary } from '../src/cases.js';
import { ERROR_TYPES } from '../src/taxonomy.js';
import { caughtFaultLabel, evaluateCaseAttempt, finishNeedsConfirmation, latestLockedAnnotation, annotationOutcome } from '../src/scoring.js';
import { createMemoryStorage, loadProgressFromStorage, saveProgressToStorage, REDPEN_STORAGE_KEY } from '../src/storage.js';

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
  assert.equal(afterReload.correction.score, atSubmit.correction.score);
  assert.equal(afterReload.correction.score, 1);
  assert.deepEqual(afterReload.correction.missing, []);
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
  assert.equal(outcome.correction, null);
  assert.equal(outcome.chosenTypeName, 'Boundary error');
});
