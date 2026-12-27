import { ERROR_TYPES, ERROR_TYPE_IDS, errorTypeById, faultAcceptsType } from './taxonomy.js';
import { checkKeyConcepts } from './correction.js';

// Confidence is bounded to the 50-100 domain the UI offers. The floor is enforced here in the
// engine and again in storage normalization, so a legacy or hand-edited record below 50 cannot
// reach scoring or survive a storage round trip. The fallback for nonnumeric input is 60.
export function clampConfidence(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 60;
  return Math.max(50, Math.min(100, Math.round(number)));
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
  if (revealed && evaluation.faultCount === 0) return 'No seeded faults';
  if (revealed) return `${count}/${evaluation.faultCount} ${Math.max(count, evaluation.faultCount) === 1 ? 'fault' : 'faults'} caught`;
  return `${count} ${count === 1 ? 'fault' : 'faults'} caught`;
}

export function countLabel(count, singular, plural) {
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

export function round1(value) {
  return Math.round(value * 10) / 10;
}

export function ratio(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : 0;
}

// A share is null when nothing has been counted for it yet, which reads as not measured.
export function percentOrNull(numerator, denominator) {
  return denominator > 0 ? round1((numerator / denominator) * 100) : null;
}

export const HEADLINE_WEIGHTS = Object.freeze({ detection: 0.5, type: 0.3, calibration: 0.2 });

// The headline score, from 0 to 1, for one case or for several pooled cases. It reads three
// things only: which steps were marked, how they were classified, and how confident each mark was.
// The written repair is never an input, because a word search cannot judge an explanation.
//
// With seeded faults, the whole score is gated by detection F1 and then by an anti-spam multiplier
// that shrinks as the false-alarm share of clean steps rises. Type accuracy and calibration earn
// their weight only inside that gate, so marking every step cannot outscore catching even one
// fault cleanly: false alarms lower precision, lower F1, and shrink the anti-spam multiplier,
// while missed faults lower recall and so lower F1. Marks that catch nothing earn nothing because
// F1 is zero. The anti-spam multiplier is 1 / (1 + falsePositiveRate), so a clean record keeps the
// full F1 value and a mark-everything record halves it before type and calibration are applied.
// Regression tests cover all ten cases and prove mark-all scores strictly below one careful catch.
//
// Without seeded faults, F1 and type accuracy have no meaning. The share of clean steps left
// unmarked stands in for both, and leaving every step unmarked is the perfect answer.
export function headlineScore01({ faults, clean, marks, caught, typeCorrect, falsePositives, calibrationSquaredError }) {
  const { detection, type, calibration } = HEADLINE_WEIGHTS;
  const calibration01 = marks > 0 ? Math.max(0, 1 - (calibrationSquaredError / marks)) : 0;
  if (faults === 0) {
    if (marks === 0) return 1;
    return (1 - ratio(falsePositives, clean)) * (detection + type + (calibration * calibration01));
  }
  const precision = ratio(caught, marks);
  const recall = ratio(caught, faults);
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const falsePositiveRate = ratio(falsePositives, clean);
  const antiSpamGate = 1 / (1 + falsePositiveRate);
  return f1 * antiSpamGate * (detection + (type * ratio(typeCorrect, caught)) + (calibration * calibration01));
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
  const conceptChecks = [];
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
      if (faultAcceptsType(segment.fault, annotation.type)) {
        correctDetections[correctDetections.length - 1].typeCorrect = true;
      } else {
        wrongType.push({ segment, annotation });
        correctDetections[correctDetections.length - 1].typeCorrect = false;
      }
      conceptChecks.push({
        segment,
        annotation,
        result: checkKeyConcepts(annotation.correction, segment.fault)
      });
    } else {
      falsePositives.push({ segment, annotation });
    }
  }

  const detectedIds = new Set(correctDetections.map((item) => item.segment.id));
  const missedFaults = faulty.filter((segment) => !detectedIds.has(segment.id));
  const typeCorrectCount = correctDetections.filter((item) => item.typeCorrect).length;
  const precision = ratio(correctDetections.length, marked.length);
  const recall = ratio(correctDetections.length, faulty.length);
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const calibrationError = marked.length ? calibrationSquaredError / marked.length : null;
  const overall01 = headlineScore01({
    faults: faulty.length,
    clean: cleanCount,
    marks: marked.length,
    caught: correctDetections.length,
    typeCorrect: typeCorrectCount,
    falsePositives: falsePositives.length,
    calibrationSquaredError
  });

  const segmentResults = caseData.segments.map((segment) => {
    const annotation = latest.get(segment.id);
    let status = 'clean-unmarked';
    if (segment.fault && !annotation) status = 'missed';
    if (segment.fault && annotation) status = faultAcceptsType(segment.fault, annotation.type) ? 'correct' : 'wrong-type';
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
    rubricTermsMatched: conceptChecks.reduce((sum, item) => sum + item.result.matchedCount, 0),
    rubricTermsTotal: conceptChecks.reduce((sum, item) => sum + item.result.totalCount, 0),
    calibrationSquaredError,
    precision: percentOrNull(correctDetections.length, marked.length),
    recall: percentOrNull(correctDetections.length, faulty.length),
    f1: faulty.length ? round1(f1 * 100) : null,
    typeAccuracy: percentOrNull(typeCorrectCount, correctDetections.length),
    falseAlarmRate: percentOrNull(falsePositives.length, cleanCount),
    calibrationError: calibrationError === null ? null : round1(calibrationError * 100),
    calibrationScore: calibrationError === null ? null : round1((1 - calibrationError) * 100),
    overall: round1(overall01 * 100),
    allFaultsCaught: missedFaults.length === 0 && faulty.length > 0,
    segmentResults: Object.freeze(segmentResults),
    conceptChecks: Object.freeze(conceptChecks),
    missed: Object.freeze(missedFaults.map((segment) => segment.id)),
    falseAlarmIds: Object.freeze(falsePositives.map((item) => item.segment.id))
  });
}

// Signed calibration feedback, shown once at least five marks have been graded. It compares the
// mean confidence the student reported with the share of marks that were actually right, and
// names the direction of the gap in plain language.
export function calibrationFeedback(annotations, cases) {
  const graded = (annotations || []).filter((annotation) => {
    if (!annotation) return false;
    const caseData = (cases || []).find((item) => item.id === annotation.caseId);
    if (!caseData) return false;
    return caseData.segments.some((segment) => segment.id === annotation.segmentId);
  });
  if (graded.length < 5) return null;
  let confidenceSum = 0;
  let correctCount = 0;
  for (const annotation of graded) {
    const caseData = cases.find((item) => item.id === annotation.caseId);
    const segment = caseData.segments.find((item) => item.id === annotation.segmentId);
    confidenceSum += clampConfidence(annotation.confidence);
    if (segment && segment.fault) correctCount += 1;
  }
  const meanConfidence = Math.round(confidenceSum / graded.length);
  const accuracy = Math.round((correctCount / graded.length) * 100);
  const gap = meanConfidence - accuracy;
  let verdict;
  if (gap > 3) verdict = `overconfident by ${gap} points`;
  else if (gap < -3) verdict = `underconfident by ${Math.abs(gap)} points`;
  else verdict = 'Average confidence matched your hit rate.';
  const message = verdict.endsWith('.')
    ? `You averaged ${meanConfidence}% sure and were right ${accuracy}% of the time. ${verdict}`
    : `You averaged ${meanConfidence}% sure and were right ${accuracy}% of the time: ${verdict}.`;
  return Object.freeze({ meanConfidence, accuracy, gap, verdict, message, gradedMarks: graded.length });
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
// its answer key. A catch belongs to the row of the fault's primary type, also when the student
// named another type that the fault accepts. They are counted here only for a case that is revealed. A finished case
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
          if (annotation && faultAcceptsType(segment.fault, annotation.type)) unfinishedCaught += 1;
          continue;
        }
        seeded += 1;
        if (!annotation) continue;
        if (faultAcceptsType(segment.fault, annotation.type)) caught += 1;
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
      blindSpot: seeded >= 3 && catchRate < 0.67,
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
  const totals = {
    marks: 0,
    caught: 0,
    typeCorrect: 0,
    falsePositives: 0,
    wrongType: 0,
    rubricTermsMatched: 0,
    rubricTermsTotal: 0,
    calibrationSquaredError: 0
  };
  const revealed = {
    cases: 0, faults: 0, clean: 0, marks: 0, caught: 0, typeCorrect: 0, missed: 0, falsePositives: 0, wrongType: 0, calibrationSquaredError: 0
  };
  const unfinished = { cases: 0, caught: 0, wrongType: 0, falseFlags: 0 };
  for (const evaluation of evaluations) {
    totals.marks += evaluation.markedCount;
    totals.caught += evaluation.correctDetections;
    totals.typeCorrect += evaluation.typeCorrectCount;
    totals.falsePositives += evaluation.falsePositives;
    totals.wrongType += evaluation.wrongType;
    totals.rubricTermsMatched += evaluation.rubricTermsMatched;
    totals.rubricTermsTotal += evaluation.rubricTermsTotal;
    totals.calibrationSquaredError += evaluation.calibrationSquaredError;
    if (completedCases[evaluation.caseId]) {
      revealed.cases += 1;
      revealed.faults += evaluation.faultCount;
      revealed.clean += evaluation.cleanCount;
      revealed.marks += evaluation.markedCount;
      revealed.caught += evaluation.correctDetections;
      revealed.typeCorrect += evaluation.typeCorrectCount;
      revealed.missed += evaluation.missedFaults;
      revealed.falsePositives += evaluation.falsePositives;
      revealed.wrongType += evaluation.wrongType;
      revealed.calibrationSquaredError += evaluation.calibrationSquaredError;
    } else {
      unfinished.cases += 1;
      unfinished.caught += evaluation.correctDetections;
      unfinished.wrongType += evaluation.wrongType;
      unfinished.falseFlags += evaluation.falsePositives;
    }
  }
  // The headline divides by seeded-fault and clean-step counts. Until those counts are revealed,
  // even a numeric running score can be solved for them. The portfolio score and each unfinished
  // case score therefore stay unmeasured, and the running score pools revealed cases only.
  const overall01 = revealed.cases ? headlineScore01(revealed) : null;
  const visibleEvaluations = evaluations.map((evaluation) => (
    completedCases[evaluation.caseId] ? evaluation : Object.freeze({ ...evaluation, overall: null })
  ));
  return Object.freeze({
    attemptedCases: evaluations.length,
    revealedCases: revealed.cases,
    unfinishedCases: unfinished.cases,
    evaluations: Object.freeze(visibleEvaluations),
    totalSeededFaults: revealed.faults,
    caughtFaults: revealed.caught,
    missedFaults: revealed.missed,
    unfinished: Object.freeze(unfinished),
    falsePositives: totals.falsePositives,
    wrongType: totals.wrongType,
    // The same two counts for revealed cases only, so a report can pair them with caughtFaults.
    revealedFalsePositives: revealed.falsePositives,
    revealedWrongType: revealed.wrongType,
    overall: overall01 === null ? null : round1(overall01 * 100),
    precision: percentOrNull(totals.caught, totals.marks),
    recall: percentOrNull(revealed.caught, revealed.faults),
    typeAccuracy: percentOrNull(totals.typeCorrect, totals.caught),
    calibrationScore: totals.marks ? round1((1 - (totals.calibrationSquaredError / totals.marks)) * 100) : null,
    falseAlarmRate: percentOrNull(revealed.falsePositives, revealed.clean),
    // Reported beside the score, never inside it.
    rubricTermsMatched: totals.rubricTermsMatched,
    rubricTermsTotal: totals.rubricTermsTotal,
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
    // A recommendation must never promise that an unseen case contains a specific error.
    // Only revealed evidence informs the diagnosis. Choose the next worksheet in library order.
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
    const fresh = (cases || []).find((caseData) => !attempted.has(caseData.id));
    const review = (cases || []).find((caseData) => completed.has(caseData.id)
      && caseData.segments.some((segment) => segment.fault?.type === weakest.id));
    return Object.freeze({
      kind: fresh ? 'blind-spot' : 'review',
      type: weakest.id,
      label,
      caseId: fresh?.id ?? review?.id ?? null,
      message: fresh
        ? `${weakest.name} was a blind spot in your finished work. Try ${fresh.title} next. Check each step on its own merits.`
        : `Review the revealed answers for ${weakest.name} and compare your repairs with the reference.`
    });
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
  const typeCorrect = detectionCorrect && faultAcceptsType(segment.fault, annotation.type);
  const conceptCheck = detectionCorrect ? checkKeyConcepts(annotation.correction, segment.fault) : null;
  return Object.freeze({
    segment,
    detectionCorrect,
    typeCorrect,
    typeIsPrimary: detectionCorrect && segment.fault.type === annotation.type,
    conceptCheck,
    expectedType: segment.fault ? segment.fault.type : null,
    expectedTypeName: segment.fault ? errorTypeById(segment.fault.type).shortName : 'No fault',
    chosenTypeName: ERROR_TYPE_IDS.includes(annotation.type) ? errorTypeById(annotation.type).shortName : 'Unknown type'
  });
}

export function orderedCompletedCaseIds(cases, completedCases = {}, completionOrder = []) {
  const validIds = new Set((cases || []).map((item) => item.id));
  const completed = completedCases || {};
  const ordered = [];
  const seen = new Set();
  for (const caseId of Array.isArray(completionOrder) ? completionOrder : []) {
    if (typeof caseId === 'string' && validIds.has(caseId) && completed[caseId] && !seen.has(caseId)) {
      seen.add(caseId);
      ordered.push(caseId);
    }
  }
  const rest = Object.keys(completed)
    .filter((caseId) => validIds.has(caseId) && completed[caseId] && !seen.has(caseId))
    .sort((a, b) => {
      const timeA = Date.parse(completed[a]);
      const timeB = Date.parse(completed[b]);
      const finiteA = Number.isFinite(timeA);
      const finiteB = Number.isFinite(timeB);
      if (finiteA && finiteB) return timeA - timeB;
      if (finiteA) return -1;
      if (finiteB) return 1;
      return 0;
    });
  for (const caseId of rest) {
    seen.add(caseId);
    ordered.push(caseId);
  }
  return Object.freeze(ordered);
}

export function formatDeltaPoints(delta) {
  if (delta === null || !Number.isFinite(delta)) return 'Not measured';
  if (delta > 0) return `+${delta} pts`;
  if (delta < 0) return `${delta} pts`;
  return '0 pts';
}

// Tracks mastery trajectory strictly across revealed cases, so unfinished answer keys remain hidden.
export function computeMasteryTrajectory(cases, annotations, completedCases = {}, completionOrder = []) {
  const orderedIds = orderedCompletedCaseIds(cases, completedCases, completionOrder);
  const history = orderedIds.map((caseId, index) => {
    const caseData = (cases || []).find((item) => item.id === caseId);
    const evaluation = evaluateCaseAttempt(caseData, annotations);
    return Object.freeze({
      order: index + 1,
      caseId: caseData.id,
      title: caseData.title,
      completedAt: typeof completedCases[caseId] === 'string' ? completedCases[caseId] : null,
      overall: evaluation.overall,
      recall: evaluation.recall,
      calibrationScore: evaluation.calibrationScore,
      faultCount: evaluation.faultCount,
      correctDetections: evaluation.correctDetections,
      falsePositives: evaluation.falsePositives,
      isCleanCase: evaluation.faultCount === 0
    });
  });

  const blindSpots = computeBlindSpots(cases, annotations, completedCases);
  const tested = blindSpots.filter((spot) => !spot.untested);
  const weakestSpot = tested.length
    ? tested.slice().sort((a, b) => (a.catchRate - b.catchRate) || (b.seeded - a.seeded))[0]
    : null;
  const strongestSpot = tested.length
    ? tested.slice().sort((a, b) => (b.catchRate - a.catchRate) || (b.seeded - a.seeded))[0]
    : null;
  const categoriesTied = Boolean(weakestSpot && strongestSpot && weakestSpot.catchRate === strongestSpot.catchRate);
  const strongestCategory = strongestSpot
    ? Object.freeze({ id: strongestSpot.id, name: strongestSpot.name, catchPercent: strongestSpot.catchPercent, catchRate: strongestSpot.catchRate })
    : null;
  const weakestCategory = weakestSpot
    ? Object.freeze({ id: weakestSpot.id, name: weakestSpot.name, catchPercent: weakestSpot.catchPercent, catchRate: weakestSpot.catchRate })
    : null;

  const cleanCasesCount = history.filter((entry) => entry.isCleanCase).length;
  const faultyHistory = history.filter((entry) => entry.recall !== null);
  const calibratedHistory = history.filter((entry) => entry.calibrationScore !== null);

  if (history.length === 0) {
    return Object.freeze({
      ready: false,
      completedCount: 0,
      cleanCasesCount: 0,
      history: Object.freeze([]),
      firstCase: null,
      latestCase: null,
      overallDelta: null,
      catchRateDelta: null,
      calibrationDelta: null,
      direction: 'unmeasured',
      strongestCategory: null,
      weakestCategory: null,
      categoriesTied: false,
      summary: 'Complete and reveal at least 2 cases to track score change from your first case to your latest. Cases differ in difficulty.',
      practiceFocus: 'No fault categories measured yet.'
    });
  }

  const firstCase = history[0];
  const latestCase = history[history.length - 1];

  let practiceFocus = 'No seeded fault categories measured yet because only clean cases have been revealed.';
  if (tested.length === 1) {
    practiceFocus = `${weakestCategory.name} is the only measured category so far at ${weakestCategory.catchPercent}%.`;
  } else if (categoriesTied && tested.length > 1) {
    practiceFocus = `All ${tested.length} measured fault categories are tied at ${weakestCategory.catchPercent}%.`;
  } else if (strongestCategory && weakestCategory) {
    practiceFocus = `Strongest category is ${strongestCategory.name} at ${strongestCategory.catchPercent}%. Practice ${weakestCategory.name} next at ${weakestCategory.catchPercent}%.`;
  }

  if (history.length === 1) {
    return Object.freeze({
      ready: false,
      completedCount: 1,
      cleanCasesCount,
      history: Object.freeze(history),
      firstCase,
      latestCase,
      overallDelta: null,
      catchRateDelta: null,
      calibrationDelta: null,
      direction: 'baseline',
      strongestCategory,
      weakestCategory,
      categoriesTied,
      summary: `Baseline set on ${firstCase.title} at ${firstCase.overall}%. Complete and reveal 1 more case to measure score change. Cases differ in difficulty.`,
      practiceFocus
    });
  }

  // The overall delta compares the first and latest revealed cases that have seeded faults.
  // A zero-fault clean case is scored on restraint, not on fault detection, so including it
  // would compare unlike measures.
  const faultHistory = history.filter((entry) => !entry.isCleanCase);
  const deltaFirst = faultHistory[0] || firstCase;
  const deltaLatest = faultHistory[faultHistory.length - 1] || latestCase;
  const overallDelta = faultHistory.length >= 2
    ? round1(deltaLatest.overall - deltaFirst.overall)
    : null;
  const catchRateDelta = faultyHistory.length >= 2
    ? round1(faultyHistory[faultyHistory.length - 1].recall - faultyHistory[0].recall)
    : null;
  const calibrationDelta = calibratedHistory.length >= 2
    ? round1(calibratedHistory[calibratedHistory.length - 1].calibrationScore - calibratedHistory[0].calibrationScore)
    : null;
  const direction = overallDelta === null ? 'unmeasured' : overallDelta > 0 ? 'improved' : overallDelta < 0 ? 'declined' : 'steady';

  const parts = [];
  if (overallDelta !== null) {
    parts.push(`Across ${history.length} revealed cases, the score moved from ${deltaFirst.overall}% (${deltaFirst.title}) to ${deltaLatest.overall}% (${deltaLatest.title}), a change of ${formatDeltaPoints(overallDelta)}. Cases differ in difficulty.`);
  } else {
    parts.push(`Across ${history.length} revealed cases, a score change needs at least 2 cases with seeded faults. Cases differ in difficulty.`);
  }
  if (catchRateDelta !== null) {
    parts.push(`Fault catch rate moved from ${faultyHistory[0].recall}% to ${faultyHistory[faultyHistory.length - 1].recall}% (${formatDeltaPoints(catchRateDelta)}).`);
  } else if (cleanCasesCount > 0) {
    parts.push(`Catch-rate delta needs at least 2 revealed cases with seeded faults (${countLabel(cleanCasesCount, 'clean case', 'clean cases')} scored on restraint).`);
  }

  return Object.freeze({
    ready: true,
    completedCount: history.length,
    cleanCasesCount,
    history: Object.freeze(history),
    firstCase,
    latestCase,
    overallDelta,
    catchRateDelta,
    calibrationDelta,
    direction,
    strongestCategory,
    weakestCategory,
    categoriesTied,
    summary: parts.join(' '),
    practiceFocus
  });
}
