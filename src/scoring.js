import { ERROR_TYPES, ERROR_TYPE_IDS, errorTypeById } from './taxonomy.js';
import { evaluateCorrection } from './correction.js';

export function clampConfidence(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 60;
  return Math.max(0, Math.min(100, Math.round(number)));
}

export function latestAnnotationsBySegment(annotations, caseId) {
  const latest = new Map();
  for (const annotation of annotations || []) {
    if (!annotation || annotation.caseId !== caseId) continue;
    latest.set(annotation.segmentId, annotation);
  }
  return latest;
}

function annotationTime(annotation) {
  const parsed = Date.parse(annotation.at);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

// Fault totals belong to the answer key, so a catch count is shown against its total only
// once the case is revealed.
export function caughtFaultLabel(evaluation, revealed) {
  const count = evaluation.correctDetections;
  if (revealed) return `${count}/${evaluation.faultCount} ${Math.max(count, evaluation.faultCount) === 1 ? 'fault' : 'faults'} caught`;
  return `${count} ${count === 1 ? 'fault' : 'faults'} caught`;
}

function countLabel(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}

// A case that has marks but is not revealed yet is unfinished. Its catches are the student's own
// evidence, so the table lists them without the seeded total that is still hidden.
export function blindSpotCaughtLabel(spot) {
  if (!spot.unfinishedCaught) return spot.untested ? 'untested' : `${spot.caught}/${spot.seeded}`;
  const waiting = spot.unfinishedCaught === 1
    ? '1 catch in an unfinished case'
    : `${spot.unfinishedCaught} catches in unfinished cases`;
  return spot.untested ? waiting : `${spot.caught}/${spot.seeded} and ${waiting}`;
}

export function unfinishedCatchLabel(unfinished) {
  const catches = countLabel(unfinished.caught, 'catch', 'catches');
  const cases = countLabel(unfinished.cases, 'unfinished case', 'unfinished cases');
  return `${catches} in ${cases} ${unfinished.caught === 1 ? 'is' : 'are'} waiting to be counted.`;
}

export function unfinishedMarksLabel(unfinished) {
  const where = unfinished.cases === 1 ? 'in 1 unfinished case' : `in ${unfinished.cases} unfinished cases`;
  const marks = [
    countLabel(unfinished.caught, 'catch', 'catches'),
    countLabel(unfinished.wrongType, 'wrong-type mark', 'wrong-type marks'),
    countLabel(unfinished.falseFlags, 'false flag', 'false flags')
  ];
  return `Not counted yet, ${where}: ${marks.join(', ')}. They are added when each case is revealed.`;
}

// Revealing a case locks it and shows every seeded fault, so an unmarked case asks first.
export function finishNeedsConfirmation(caseData, annotations) {
  if (!caseData) return false;
  return latestAnnotationsBySegment(annotations, caseData.id).size === 0;
}

// The most recently locked annotation in a case, so its feedback can be shown again later.
export function latestLockedAnnotation(caseData, annotations) {
  if (!caseData) return null;
  let latest = null;
  for (const annotation of latestAnnotationsBySegment(annotations, caseData.id).values()) {
    if (!latest || annotationTime(annotation) > annotationTime(latest)) latest = annotation;
  }
  return latest;
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function ratio(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : 0;
}

function pooledOverall01(evaluations) {
  const totals = evaluations.reduce((sum, evaluation) => {
    sum.faults += evaluation.faultCount;
    sum.clean += evaluation.cleanCount;
    sum.marks += evaluation.markedCount;
    sum.caught += evaluation.correctDetections;
    sum.typeCorrect += evaluation.typeCorrectCount;
    sum.falsePositives += evaluation.falsePositives;
    sum.correctionScore += evaluation.correctionScoreTotal;
    sum.calibrationSquaredError += evaluation.calibrationSquaredError;
    return sum;
  }, {
    faults: 0,
    clean: 0,
    marks: 0,
    caught: 0,
    typeCorrect: 0,
    falsePositives: 0,
    correctionScore: 0,
    calibrationSquaredError: 0
  });
  const precision = ratio(totals.caught, totals.marks);
  const recall = ratio(totals.caught, totals.faults);
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const typeAccuracy = ratio(totals.typeCorrect, totals.caught);
  const correctionMean = ratio(totals.correctionScore, totals.caught);
  const falseAlarmRate = ratio(totals.falsePositives, totals.clean);
  const calibrationError = totals.marks ? totals.calibrationSquaredError / totals.marks : 1;
  const calibrationScore = Math.max(0, 1 - calibrationError);
  const engagement = totals.marks ? 1 : 0;
  return engagement * ((0.35 * f1) + (0.20 * typeAccuracy * recall) + (0.20 * correctionMean * recall) + (0.15 * calibrationScore) + (0.10 * (1 - falseAlarmRate)));
}

export function evaluateCaseAttempt(caseData, annotations) {
  if (!caseData) throw new Error('evaluateCaseAttempt requires case data');
  const latest = latestAnnotationsBySegment(annotations, caseData.id);
  const faulty = caseData.segments.filter((segment) => segment.fault);
  const faultyIds = new Set(faulty.map((segment) => segment.id));
  const cleanCount = caseData.segments.length - faulty.length;
  const marked = Array.from(latest.values());
  const correctDetections = [];
  const falsePositives = [];
  const wrongType = [];
  const correctionResults = [];
  let calibrationSquaredError = 0;

  for (const annotation of marked) {
    const segment = caseData.segments.find((item) => item.id === annotation.segmentId);
    if (!segment) continue;
    const detectionCorrect = Boolean(segment.fault);
    const confidence01 = clampConfidence(annotation.confidence) / 100;
    const actual01 = detectionCorrect ? 1 : 0;
    calibrationSquaredError += (confidence01 - actual01) ** 2;
    if (detectionCorrect) {
      correctDetections.push({ segment, annotation });
      if (annotation.type === segment.fault.type) {
        correctDetections[correctDetections.length - 1].typeCorrect = true;
      } else {
        wrongType.push({ segment, annotation });
        correctDetections[correctDetections.length - 1].typeCorrect = false;
      }
      correctionResults.push({
        segment,
        annotation,
        result: evaluateCorrection(annotation.correction, segment.fault)
      });
    } else {
      falsePositives.push({ segment, annotation });
    }
  }

  const detectedIds = new Set(correctDetections.map((item) => item.segment.id));
  const missedFaults = faulty.filter((segment) => !detectedIds.has(segment.id));
  const typeCorrectCount = correctDetections.filter((item) => item.typeCorrect).length;
  const correctionScoreTotal = correctionResults.reduce((sum, item) => sum + item.result.score, 0);
  const correctionMean = correctionResults.length ? correctionScoreTotal / correctionResults.length : 0;
  const precision = ratio(correctDetections.length, marked.length);
  const recall = ratio(correctDetections.length, faulty.length);
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const typeAccuracy = ratio(typeCorrectCount, correctDetections.length);
  const falseAlarmRate = ratio(falsePositives.length, cleanCount);
  const calibrationError = marked.length ? calibrationSquaredError / marked.length : 1;
  const calibrationScore = Math.max(0, 1 - calibrationError);
  const engagement = marked.length ? 1 : 0;
  const overall01 = engagement * ((0.35 * f1) + (0.20 * typeAccuracy * recall) + (0.20 * correctionMean * recall) + (0.15 * calibrationScore) + (0.10 * (1 - falseAlarmRate)));

  const segmentResults = caseData.segments.map((segment) => {
    const annotation = latest.get(segment.id);
    let status = 'clean-unmarked';
    if (segment.fault && !annotation) status = 'missed';
    if (segment.fault && annotation) status = annotation.type === segment.fault.type ? 'correct' : 'wrong-type';
    if (!segment.fault && annotation) status = 'false-alarm';
    return Object.freeze({ segment, annotation: annotation || null, status });
  });

  return Object.freeze({
    caseId: caseData.id,
    title: caseData.title,
    totalSegments: caseData.segments.length,
    cleanCount,
    faultCount: faulty.length,
    markedCount: marked.length,
    correctDetections: correctDetections.length,
    falsePositives: falsePositives.length,
    missedFaults: missedFaults.length,
    wrongType: wrongType.length,
    typeCorrectCount,
    correctionScoreTotal,
    calibrationSquaredError,
    precision: round1(precision * 100),
    recall: round1(recall * 100),
    f1: round1(f1 * 100),
    typeAccuracy: round1(typeAccuracy * 100),
    correctionMean: round1(correctionMean * 100),
    falseAlarmRate: round1(falseAlarmRate * 100),
    calibrationError: round1(calibrationError * 100),
    calibrationScore: round1(calibrationScore * 100),
    overall: round1(overall01 * 100),
    allFaultsCaught: missedFaults.length === 0 && faulty.length > 0,
    segmentResults: Object.freeze(segmentResults),
    correctionResults: Object.freeze(correctionResults),
    missed: Object.freeze(missedFaults.map((segment) => segment.id)),
    falseAlarmIds: Object.freeze(falsePositives.map((item) => item.segment.id))
  });
}

export function attemptedCaseIds(annotations, completedCases = {}) {
  const ids = [];
  const seen = new Set();
  const add = (caseId) => {
    if (!caseId || seen.has(caseId)) return;
    seen.add(caseId);
    ids.push(caseId);
  };
  for (const annotation of annotations || []) add(annotation && annotation.caseId);
  for (const [caseId, completed] of Object.entries(completedCases || {})) {
    if (completed) add(caseId);
  }
  return ids;
}

// How many faults a case seeds, which types they are, and so how many steps are clean belong to
// its answer key. They are counted here only for a case that is revealed. A finished case
// (completedCases) is always a revealed one.
export function computeBlindSpots(cases, annotations, completedCases = {}) {
  const attempted = new Set(attemptedCaseIds(annotations, completedCases));
  const relevantCases = (cases || []).filter((caseData) => attempted.has(caseData.id));
  return ERROR_TYPES.map((type) => {
    let seeded = 0;
    let caught = 0;
    let wrongType = 0;
    let falseFlags = 0;
    let unfinishedCaught = 0;
    for (const caseData of relevantCases) {
      const revealed = Boolean(completedCases[caseData.id]);
      const latest = latestAnnotationsBySegment(annotations, caseData.id);
      for (const segment of caseData.segments) {
        const annotation = latest.get(segment.id);
        if (!segment.fault) {
          if (revealed && annotation && annotation.type === type.id) falseFlags += 1;
          continue;
        }
        if (segment.fault.type !== type.id) continue;
        if (!revealed) {
          if (annotation && annotation.type === type.id) unfinishedCaught += 1;
          continue;
        }
        seeded += 1;
        if (!annotation) continue;
        if (annotation.type === type.id) caught += 1;
        else wrongType += 1;
      }
    }
    const catchRate = ratio(caught, seeded);
    return Object.freeze({
      id: type.id,
      name: type.shortName,
      color: type.color,
      description: type.description,
      studentCue: type.studentCue,
      seeded,
      caught,
      wrongType,
      falseFlags,
      unfinishedCaught,
      catchRate,
      catchPercent: round1(catchRate * 100),
      blindSpot: seeded > 0 && catchRate < 0.67,
      untested: seeded === 0
    });
  });
}

export function evaluatePortfolio(cases, annotations, completedCases = {}) {
  const ids = attemptedCaseIds(annotations, completedCases);
  const evaluations = ids
    .map((caseId) => {
      const caseData = (cases || []).find((item) => item.id === caseId);
      return caseData ? evaluateCaseAttempt(caseData, annotations) : null;
    })
    .filter(Boolean);
  const totals = evaluations.reduce((sum, evaluation) => {
    sum.faults += evaluation.faultCount;
    sum.clean += evaluation.cleanCount;
    sum.marks += evaluation.markedCount;
    sum.caught += evaluation.correctDetections;
    sum.typeCorrect += evaluation.typeCorrectCount;
    sum.falsePositives += evaluation.falsePositives;
    sum.missed += evaluation.missedFaults;
    sum.wrongType += evaluation.wrongType;
    sum.correctionScore += evaluation.correctionScoreTotal;
    sum.calibrationSquaredError += evaluation.calibrationSquaredError;
    if (completedCases[evaluation.caseId]) {
      sum.revealed.cases += 1;
      sum.revealed.faults += evaluation.faultCount;
      sum.revealed.clean += evaluation.cleanCount;
      sum.revealed.caught += evaluation.correctDetections;
      sum.revealed.missed += evaluation.missedFaults;
      sum.revealed.falsePositives += evaluation.falsePositives;
      sum.revealed.wrongType += evaluation.wrongType;
    } else {
      sum.unfinished.cases += 1;
      sum.unfinished.caught += evaluation.correctDetections;
      sum.unfinished.wrongType += evaluation.wrongType;
      sum.unfinished.falseFlags += evaluation.falsePositives;
    }
    return sum;
  }, {
    faults: 0,
    clean: 0,
    marks: 0,
    caught: 0,
    typeCorrect: 0,
    falsePositives: 0,
    missed: 0,
    wrongType: 0,
    correctionScore: 0,
    calibrationSquaredError: 0,
    revealed: { cases: 0, faults: 0, clean: 0, caught: 0, missed: 0, falsePositives: 0, wrongType: 0 },
    unfinished: { cases: 0, caught: 0, wrongType: 0, falseFlags: 0 }
  });
  const precision = ratio(totals.caught, totals.marks);
  const recall = ratio(totals.caught, totals.faults);
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const typeAccuracy = ratio(totals.typeCorrect, totals.caught);
  const correctionMean = ratio(totals.correctionScore, totals.caught);
  const falseAlarmRate = ratio(totals.falsePositives, totals.clean);
  const calibrationError = totals.marks ? totals.calibrationSquaredError / totals.marks : 1;
  const calibrationScore = Math.max(0, 1 - calibrationError);
  // The published score weights divide by seeded-fault and clean-step counts. Until those counts
  // are revealed, even a numeric running score can be solved for them. The portfolio score and
  // each unfinished case score therefore stay unmeasured, and the running score pools revealed
  // cases only.
  const revealedEvaluations = evaluations.filter((evaluation) => completedCases[evaluation.caseId]);
  const overall01 = revealedEvaluations.length ? pooledOverall01(revealedEvaluations) : null;
  const visibleEvaluations = evaluations.map((evaluation) => (
    completedCases[evaluation.caseId] ? evaluation : Object.freeze({ ...evaluation, overall: null })
  ));
  const revealedRecall = totals.revealed.faults ? ratio(totals.revealed.caught, totals.revealed.faults) : null;
  const revealedFalseAlarmRate = totals.revealed.clean ? ratio(totals.revealed.falsePositives, totals.revealed.clean) : null;
  return Object.freeze({
    attemptedCases: evaluations.length,
    revealedCases: totals.revealed.cases,
    unfinishedCases: totals.unfinished.cases,
    evaluations: Object.freeze(visibleEvaluations),
    totalSeededFaults: totals.revealed.faults,
    caughtFaults: totals.revealed.caught,
    missedFaults: totals.revealed.missed,
    unfinished: Object.freeze({ ...totals.unfinished }),
    falsePositives: totals.falsePositives,
    wrongType: totals.wrongType,
    // The same two counts for revealed cases only, so a report can pair them with caughtFaults.
    revealedFalsePositives: totals.revealed.falsePositives,
    revealedWrongType: totals.revealed.wrongType,
    overall: overall01 === null ? null : round1(overall01 * 100),
    precision: round1(precision * 100),
    recall: revealedRecall === null ? null : round1(revealedRecall * 100),
    f1: round1(f1 * 100),
    typeAccuracy: round1(typeAccuracy * 100),
    correctionMean: round1(correctionMean * 100),
    calibrationScore: round1(calibrationScore * 100),
    falseAlarmRate: revealedFalseAlarmRate === null ? null : round1(revealedFalseAlarmRate * 100),
    blindSpots: Object.freeze(computeBlindSpots(cases, annotations, completedCases))
  });
}

export function nextPracticeRecommendation(cases, annotations, completedCases = {}) {
  const blindSpots = computeBlindSpots(cases, annotations, completedCases);
  const weakest = blindSpots
    .filter((spot) => !spot.untested && spot.blindSpot)
    .sort((a, b) => (a.catchRate - b.catchRate) || (b.seeded - a.seeded))[0];
  const attempted = new Set(attemptedCaseIds(annotations, completedCases));
  const completed = new Set(Object.keys(completedCases || {}).filter((caseId) => completedCases[caseId]));
  if (weakest) {
    const type = errorTypeById(weakest.id);
    const label = type ? type.shortName : weakest.id;
    const candidates = (cases || []).filter((caseData) => caseData.segments.some((segment) => segment.fault && segment.fault.type === weakest.id));
    // New practice for the weak type is an unopened case. A case that has been started is not
    // inspected, because its answer key stays hidden until it is revealed.
    const fresh = candidates.find((caseData) => !completed.has(caseData.id) && !attempted.has(caseData.id));
    if (fresh) {
      return Object.freeze({
        kind: 'blind-spot',
        type: weakest.id,
        label,
        caseId: fresh.id,
        message: `${weakest.name} is the weakest measured category. Practice an unopened case that seeds it deliberately.`
      });
    }
    const started = (cases || []).find((caseData) => attempted.has(caseData.id) && !completed.has(caseData.id));
    if (started) {
      return Object.freeze({
        kind: 'review',
        type: weakest.id,
        label,
        caseId: started.id,
        message: `${weakest.name} is the weakest measured category so far. Finish a case you have started, because its evidence counts once its answers are revealed.`
      });
    }
    if (candidates.length) {
      return Object.freeze({
        kind: 'review',
        type: weakest.id,
        label,
        caseId: candidates[0].id,
        message: `${weakest.name} is the weakest measured category, but every case seeding it has revealed answers. Review a prior case rather than counting it as new evidence.`
      });
    }
  }
  const unattempted = (cases || []).find((caseData) => !attempted.has(caseData.id));
  if (unattempted) {
    return Object.freeze({
      kind: 'new-case',
      type: null,
      label: unattempted.subject,
      caseId: unattempted.id,
      message: `${unattempted.title} is unattempted and will broaden the calibration evidence.`
    });
  }
  return Object.freeze({
    kind: 'review',
    type: null,
    label: 'Review',
    caseId: null,
    message: 'Every available case has evidence. Review corrections or export the local report.'
  });
}

export function annotationOutcome(caseData, annotation) {
  if (!caseData || !annotation) return null;
  const segment = caseData.segments.find((item) => item.id === annotation.segmentId);
  if (!segment) return null;
  const detectionCorrect = Boolean(segment.fault);
  const typeCorrect = detectionCorrect && segment.fault.type === annotation.type;
  const correction = detectionCorrect ? evaluateCorrection(annotation.correction, segment.fault) : null;
  return Object.freeze({
    segment,
    detectionCorrect,
    typeCorrect,
    correction,
    expectedType: segment.fault ? segment.fault.type : null,
    expectedTypeName: segment.fault ? errorTypeById(segment.fault.type).shortName : 'No fault',
    chosenTypeName: ERROR_TYPE_IDS.includes(annotation.type) ? errorTypeById(annotation.type).shortName : 'Unknown type'
  });
}
