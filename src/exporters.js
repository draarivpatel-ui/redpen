import { evaluatePortfolio, evaluateCaseAttempt, annotationOutcome, blindSpotCaughtLabel, unfinishedMarksLabel } from './scoring.js';
import { rubricTermsLabel } from './correction.js';
import { errorTypeById } from './taxonomy.js';

// A leading apostrophe makes a spreadsheet read the cell as text. The full-width forms are covered
// because some spreadsheets treat them as the plain sign.
export function neutralizeFormula(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /^\s*[=+\-@\uff1d\uff0b\uff0d\uff20]/.test(text) || /^[\t\r\n]/.test(text) ? `'${text}` : text;
}

export function escapeCsvCell(value) {
  let text = neutralizeFormula(value);
  if (/[",\n\r]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

// Case titles can come from a shared link, so characters that could close a table cell, open a tag,
// or build a link are escaped along with the pipe.
export function escapeMarkdownCell(value) {
  return String(value === null || value === undefined ? '' : value).replace(/[\\|<>`[\]]/g, '\\$&').replace(/\s+/g, ' ').trim();
}

// A rate is null while there is nothing to measure it on, or while its answer key is hidden.
function markdownRate(value) {
  return value === null ? 'not measured' : `${value}%`;
}


function fencedPlainText(value) {
  const text = String(value === null || value === undefined ? '' : value);
  const runs = Array.from(text.matchAll(/`+/g), (match) => match[0].length);
  const fence = '`'.repeat(Math.max(3, ...runs.map((length) => length + 1)));
  return [`${fence}text`, text, fence];
}

function typeResultLabel(outcome) {
  if (!outcome.detectionCorrect) return 'not applicable';
  if (!outcome.typeCorrect) return 'wrong type';
  return outcome.typeIsPrimary ? 'correct type' : 'accepted secondary type';
}

function annotationRows(cases, annotations) {
  const rows = [];
  for (const annotation of annotations || []) {
    const caseData = (cases || []).find((item) => item.id === annotation.caseId);
    if (!caseData) continue;
    const outcome = annotationOutcome(caseData, annotation);
    if (!outcome) continue;
    rows.push({
      caseId: caseData.id,
      caseTitle: caseData.title,
      subject: caseData.subject,
      segmentId: annotation.segmentId,
      segmentLabel: outcome.segment.label,
      chosenType: annotation.type,
      chosenTypeName: outcome.chosenTypeName,
      expectedType: outcome.expectedType || 'clean',
      expectedTypeName: outcome.expectedTypeName,
      detection: outcome.detectionCorrect ? 'correct detection' : 'false alarm',
      typeResult: typeResultLabel(outcome),
      rubricTermsMatched: outcome.conceptCheck ? outcome.conceptCheck.matchedCount : null,
      rubricTermsTotal: outcome.conceptCheck ? outcome.conceptCheck.totalCount : null,
      correction: annotation.correction,
      confidence: annotation.confidence,
      source: annotation.source,
      at: annotation.at
    });
  }
  return rows;
}

function completionRows(cases, completedCases, annotations) {
  return (cases || [])
    .filter((caseData) => completedCases && completedCases[caseData.id])
    .map((caseData) => {
      const evaluation = evaluateCaseAttempt(caseData, annotations || []);
      return {
        caseId: caseData.id,
        caseTitle: caseData.title,
        subject: caseData.subject,
        segmentId: '',
        segmentLabel: 'case pass',
        chosenTypeName: '',
        expectedTypeName: '',
        detection: 'pass finished',
        typeResult: 'not applicable',
        rubricTermsMatched: null,
        rubricTermsTotal: null,
        correction: `score ${evaluation.overall}%, recall ${evaluation.recall === null ? 'not measured' : `${evaluation.recall}%`}, false alarms ${evaluation.falsePositives}`,
        confidence: '',
        source: 'completion',
        at: completedCases[caseData.id]
      };
    });
}

// One row per missed fault, but only for cases whose answers have been revealed. An unrevealed
// case must never leak its answer key into an export.
function missedFaultRows(cases, completedCases, annotations) {
  const rows = [];
  for (const caseData of cases || []) {
    if (!completedCases || !completedCases[caseData.id]) continue;
    const evaluation = evaluateCaseAttempt(caseData, annotations || []);
    for (const segment of caseData.segments) {
      if (!segment.fault) continue;
      const annotation = (annotations || []).find((item) => item.caseId === caseData.id && item.segmentId === segment.id);
      if (annotation) continue;
      rows.push({
        caseId: caseData.id,
        caseTitle: caseData.title,
        subject: caseData.subject,
        segmentId: segment.id,
        segmentLabel: segment.label,
        chosenTypeName: '',
        expectedTypeName: errorTypeById(segment.fault.type)?.shortName || segment.fault.type,
        detection: 'missed fault',
        typeResult: 'not applicable',
        rubricTermsMatched: null,
        rubricTermsTotal: null,
        correction: segment.fault.correction,
        confidence: '',
        source: 'revealed',
        at: completedCases[caseData.id]
      });
    }
  }
  return rows;
}

export function buildCsvReport(cases, annotations, completedCases = {}, studentCode = '') {
  const header = [
    'record_type', 'case_id', 'case_title', 'subject', 'segment_id', 'segment_label', 'chosen_type',
    'expected_type', 'detection', 'type_result', 'rubric_terms_matched', 'rubric_terms_listed', 'confidence',
    'source', 'timestamp', 'correction'
  ];
  const lines = [header.map(escapeCsvCell).join(',')];
  if (studentCode) {
    lines.push(['student_code', '', '', '', '', '', '', '', '', '', '', '', '', '', '', studentCode].map(escapeCsvCell).join(','));
  }
  const rows = [
    ...annotationRows(cases, annotations).map((row) => ['annotation', row]),
    ...completionRows(cases, completedCases, annotations).map((row) => ['case-completion', row]),
    ...missedFaultRows(cases, completedCases, annotations).map((row) => ['missed-fault', row])
  ];
  for (const [recordType, row] of rows) {
    lines.push([
      recordType,
      row.caseId,
      row.caseTitle,
      row.subject,
      row.segmentId,
      row.segmentLabel,
      row.chosenTypeName,
      row.expectedTypeName,
      row.detection,
      row.typeResult,
      row.rubricTermsMatched,
      row.rubricTermsTotal,
      row.confidence,
      row.source,
      row.at,
      row.correction
    ].map(escapeCsvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function buildJsonReport(cases, progress, generatedAt = '1970-01-01T00:00:00.000Z') {
  const completedCases = progress.completedCases || {};
  const portfolio = evaluatePortfolio(cases, progress.annotations || [], completedCases);
  const isRevealed = (caseId) => Boolean(completedCases[caseId]);
  return JSON.stringify({
    schema: 'redpen-report/v2',
    generatedAt,
    studentCode: progress.studentCode || '',
    privacy: 'All annotations and scoring evidence are local to the exporting browser.',
    scoring: 'The overall score uses detection F1 as a gate on error type and confidence. Rubric term counts are a word search on the written repair and are not scored.',
    // Counts of faults and marks cover revealed cases, as caughtFaults does. Marks waiting in a case
    // still in progress are listed apart, the same way the blind spots list them.
    summary: {
      attemptedCases: portfolio.attemptedCases,
      revealedCases: portfolio.revealedCases,
      unfinishedCases: portfolio.unfinishedCases,
      completedCases: Object.keys(completedCases).filter((caseId) => completedCases[caseId]).length,
      totalSeededFaults: portfolio.totalSeededFaults,
      caughtFaults: portfolio.caughtFaults,
      missedFaults: portfolio.missedFaults,
      falsePositives: portfolio.revealedFalsePositives,
      wrongType: portfolio.revealedWrongType,
      unfinishedCaught: portfolio.unfinished.caught,
      unfinishedWrongType: portfolio.unfinished.wrongType,
      unfinishedFalseFlags: portfolio.unfinished.falseFlags,
      overall: portfolio.overall,
      precision: portfolio.precision,
      recall: portfolio.recall,
      typeAccuracy: portfolio.typeAccuracy,
      calibrationScore: portfolio.calibrationScore,
      falseAlarmRate: portfolio.falseAlarmRate,
      rubricTermsMatched: portfolio.rubricTermsMatched,
      rubricTermsTotal: portfolio.rubricTermsTotal
    },
    blindSpots: portfolio.blindSpots,
    unfinished: portfolio.unfinished,
    cases: portfolio.evaluations.map((evaluation) => ({
      caseId: evaluation.caseId,
      title: evaluation.title,
      overall: isRevealed(evaluation.caseId) ? evaluation.overall : null,
      precision: evaluation.precision,
      recall: isRevealed(evaluation.caseId) ? evaluation.recall : null,
      typeAccuracy: evaluation.typeAccuracy,
      calibrationScore: evaluation.calibrationScore,
      falseAlarmRate: isRevealed(evaluation.caseId) ? evaluation.falseAlarmRate : null,
      rubricTermsMatched: evaluation.rubricTermsMatched,
      rubricTermsTotal: evaluation.rubricTermsTotal,
      complete: isRevealed(evaluation.caseId),
      completedAt: completedCases[evaluation.caseId] || null
    })),
    annotations: annotationRows(cases, progress.annotations || [])
  }, null, 2);
}

export function buildMarkdownReport(cases, progress, generatedAt = '1970-01-01T00:00:00.000Z') {
  const completedCases = progress.completedCases || {};
  const portfolio = evaluatePortfolio(cases, progress.annotations || [], completedCases);
  const lines = [];
  lines.push('# Redpen local grading report');
  lines.push('');
  if (progress.studentCode) {
    lines.push(`Student code: ${escapeMarkdownCell(progress.studentCode)}`);
    lines.push('');
  }
  lines.push(`Generated ${escapeMarkdownCell(generatedAt)}. This report is generated locally in the browser and is not transmitted.`);
  lines.push('');
  lines.push('## Calibration summary');
  lines.push('');
  lines.push('| Measure | Value |');
  lines.push('| --- | ---: |');
  lines.push(`| Error-Catch Calibration | ${markdownRate(portfolio.overall)} |`);
  lines.push(`| Precision | ${markdownRate(portfolio.precision)} |`);
  lines.push(`| Recall | ${markdownRate(portfolio.recall)} |`);
  lines.push(`| Error type accuracy | ${markdownRate(portfolio.typeAccuracy)} |`);
  lines.push(`| Confidence calibration | ${markdownRate(portfolio.calibrationScore)} |`);
  lines.push(`| False alarm rate | ${markdownRate(portfolio.falseAlarmRate)} |`);
  lines.push(`| Rubric terms matched, not scored | ${rubricTermsLabel(portfolio.rubricTermsMatched, portfolio.rubricTermsTotal).toLowerCase()} |`);
  lines.push('');
  lines.push('Rubric terms come from a word search on the written repair. They cannot show that an explanation is correct, so they do not affect any score.');
  lines.push('');
  lines.push('## Blind spots');
  lines.push('');
  lines.push('| Error type | Caught and typed | Seeded in revealed cases | Catch rate | Wrong type marks | False alarms |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const spot of portfolio.blindSpots) {
    lines.push(`| ${escapeMarkdownCell(spot.name)} | ${escapeMarkdownCell(blindSpotCaughtLabel(spot))} | ${spot.seeded} | ${markdownRate(spot.untested ? null : spot.catchPercent)} | ${spot.wrongType} | ${spot.falseFlags} |`);
  }
  if (portfolio.unfinishedCases > 0) {
    lines.push('');
    lines.push(unfinishedMarksLabel(portfolio.unfinished));
  }
  lines.push('');
  lines.push('## Case results');
  lines.push('');
  if (!portfolio.evaluations.length) {
    lines.push('No case evidence has been recorded yet.');
  } else {
    lines.push('| Case | Score | Precision | Recall | Type accuracy | Rubric terms matched | Pass finished |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const evaluation of portfolio.evaluations) {
      const revealed = Boolean(completedCases[evaluation.caseId]);
      lines.push(`| ${escapeMarkdownCell(evaluation.title)} | ${markdownRate(revealed ? evaluation.overall : null)} | ${markdownRate(evaluation.precision)} | ${markdownRate(revealed ? evaluation.recall : null)} | ${markdownRate(evaluation.typeAccuracy)} | ${rubricTermsLabel(evaluation.rubricTermsMatched, evaluation.rubricTermsTotal).toLowerCase()} | ${revealed ? 'yes' : 'no'} |`);
    }
    // List missed faults for revealed cases only, so an unrevealed answer key never leaks.
    for (const evaluation of portfolio.evaluations) {
      if (!completedCases[evaluation.caseId]) continue;
      const caseData = (cases || []).find((item) => item.id === evaluation.caseId);
      if (!caseData) continue;
      const missed = caseData.segments.filter((segment) => segment.fault && evaluation.missed.includes(segment.id));
      if (!missed.length) continue;
      lines.push('');
      lines.push(`### Missed faults in ${escapeMarkdownCell(evaluation.title)}`);
      lines.push('');
      for (const segment of missed) {
        const type = errorTypeById(segment.fault.type);
        lines.push(`- ${escapeMarkdownCell(segment.label)}: ${escapeMarkdownCell(type ? type.shortName : segment.fault.type)}. ${escapeMarkdownCell(segment.fault.correction)}`);
      }
    }
  }
  lines.push('');
  lines.push('## Annotation detail');
  lines.push('');
  const rows = annotationRows(cases, progress.annotations || []);
  if (!rows.length) {
    lines.push('No annotations are stored.');
  } else {
    for (const row of rows) {
      lines.push(`### ${escapeMarkdownCell(row.caseTitle)} ${escapeMarkdownCell(row.segmentLabel)}`);
      lines.push('');
      lines.push(`Detection ${row.detection}. Type result ${row.typeResult}. ${row.rubricTermsTotal === null ? '' : `Rubric terms matched ${rubricTermsLabel(row.rubricTermsMatched, row.rubricTermsTotal)}, not scored. `}Confidence ${row.confidence}%. Source ${row.source}.`);
      lines.push('');
      lines.push(...fencedPlainText(row.correction || 'No correction text was written.'));
      lines.push('');
    }
  }
  lines.push('## AI use note');
  lines.push('');
  lines.push('Redpen uses deterministic local scoring at runtime. It does not send learner work to an AI service.');
  lines.push('');
  return lines.join('\n');
}

export function exportFileNames(dateStamp = 'session', studentCode = '') {
  const safe = String(dateStamp).replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'session';
  const code = String(studentCode || '').replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase();
  const base = code ? `redpen-report-${code}-${safe}` : `redpen-report-${safe}`;
  return Object.freeze({
    csv: `${base}.csv`,
    json: `${base}.json`,
    markdown: `${base}.md`
  });
}

export function typeNameForExport(id) {
  const type = errorTypeById(id);
  return type ? type.shortName : 'Unknown type';
}
