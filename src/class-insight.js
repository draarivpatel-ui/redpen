import { REDPEN_CASES } from './cases.js';
import { ERROR_TYPE_IDS, errorTypeById, faultAcceptsType } from './taxonomy.js';
import { percentOrNull, round1, countLabel } from './scoring.js';
import { sanitizeStudentCode } from './storage.js';
import { buildJsonReport, escapeCsvCell, escapeMarkdownCell, neutralizeFormula } from './exporters.js';
import { contentDigest } from './custom-cases.js';

export const SYNTHETIC_CLASS_LABEL = 'Synthetic sample class, not a real pilot';
export const IMPORTED_CLASS_LABEL = 'Imported student reports';
export const CLASS_LIMITS = Object.freeze({ reports: 200, reportBytes: 1000000 });

function rejectedReport(message) {
  return Object.freeze({ ok: false, report: null, message });
}

// Reads one exported student report. Only what the student did is taken from the file. Which steps
// are faulty comes from the case library in this browser, so an edited verdict changes nothing.
export function parseStudentReport(text, cases) {
  if (typeof text !== 'string' || text.length > CLASS_LIMITS.reportBytes) return rejectedReport('The file is too large to be a Redpen report.');
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (_) {
    return rejectedReport('The file is not valid JSON.');
  }
  if (!raw || raw.schema !== 'redpen-report/v2' || !Array.isArray(raw.cases) || !Array.isArray(raw.annotations)) {
    return rejectedReport('The file is not a Redpen student JSON report.');
  }
  const generatedAt = typeof raw.generatedAt === 'string' ? Date.parse(raw.generatedAt) : NaN;
  if (!Number.isFinite(generatedAt)) return rejectedReport('The report has no valid date.');

  const known = new Map(cases.map((caseData) => [caseData.id, caseData]));
  const finished = new Set();
  const unfinished = new Set();
  let unknownCases = 0;
  for (const item of raw.cases) {
    if (!item || typeof item.caseId !== 'string' || typeof item.complete !== 'boolean') return rejectedReport('The report has a damaged case entry.');
    if (!known.has(item.caseId)) unknownCases += 1;
    else if (item.complete) finished.add(item.caseId);
    else unfinished.add(item.caseId);
  }
  const marks = new Map();
  for (const item of raw.annotations) {
    if (!item || typeof item.caseId !== 'string' || typeof item.segmentId !== 'string') return rejectedReport('The report has a damaged mark.');
    if (item.source === 'demo') return rejectedReport('The report comes from the Show me tour, not from a student.');
    const caseData = known.get(item.caseId);
    if (!caseData) continue;
    const { confidence } = item;
    if (!caseData.segments.some((segment) => segment.id === item.segmentId)
      || !ERROR_TYPE_IDS.includes(item.chosenType)
      || typeof confidence !== 'number' || !(confidence >= 50 && confidence <= 100)) {
      return rejectedReport('The report has a damaged mark.');
    }
    marks.set(`${item.caseId}/${item.segmentId}`, Object.freeze({
      caseId: item.caseId, segmentId: item.segmentId, type: item.chosenType, confidence, at: String(item.at)
    }));
  }
  if (!finished.size) {
    return rejectedReport(unknownCases
      ? 'The report covers a custom case that is not saved in this browser. Import its case file first.'
      : 'The report has no finished case.');
  }
  const studentCode = sanitizeStudentCode(raw.studentCode);
  const finishedAt = raw.cases.map((item) => `${item.caseId}@${item.completedAt}`).sort();
  return Object.freeze({
    ok: true,
    message: '',
    report: Object.freeze({
      // A report without a student code is recognized by its work, so the same file added twice
      // counts once and two anonymous students stay apart.
      key: studentCode ? `code:${studentCode.toLowerCase()}` : `work:${contentDigest(JSON.stringify([finishedAt, Array.from(marks.values())]))}`,
      generatedAt,
      finished,
      unfinished,
      unknownCases,
      marks
    })
  });
}

// One student counts once. When a student appears twice, the newer report wins.
export function mergeStudentReports(existing, incoming) {
  const byStudent = new Map(existing.map((report) => [report.key, report]));
  let repeated = 0;
  let overLimit = 0;
  for (const report of incoming) {
    const previous = byStudent.get(report.key);
    if (previous) repeated += 1;
    else if (byStudent.size >= CLASS_LIMITS.reports) {
      overLimit += 1;
      continue;
    }
    if (!previous || report.generatedAt >= previous.generatedAt) byStudent.set(report.key, report);
  }
  return Object.freeze({ reports: Object.freeze(Array.from(byStudent.values())), repeated, overLimit });
}

export function classCases(cases, reports) {
  return cases.filter((caseData) => reports.some((report) => report.finished.has(caseData.id)));
}

// Mean confidence minus the share of marks that were right, the same signed gap students see.
// Above zero is overconfident and below zero is underconfident.
function confidenceSummary(marks, right) {
  if (!marks.length) return { meanConfidence: null, gap: null };
  const mean = marks.reduce((sum, mark) => sum + mark.confidence, 0) / marks.length;
  return { meanConfidence: round1(mean), gap: round1(mean - (right / marks.length) * 100) };
}

// Every rate divides by the students who finished the case. An unfinished pass has steps the
// student may not have reached, so it is counted beside the table and never inside it.
export function summarizeClass(caseData, reports) {
  const finished = reports.filter((report) => report.finished.has(caseData.id));
  const students = finished.length;
  const totals = { faultyChances: 0, caught: 0, cleanChances: 0, falseAlarms: 0, marks: [] };
  const steps = caseData.segments.map((segment) => {
    const marks = finished.map((report) => report.marks.get(`${caseData.id}/${segment.id}`)).filter(Boolean);
    const flagged = marks.length;
    const faulty = Boolean(segment.fault);
    const typeCorrect = faulty ? marks.filter((mark) => faultAcceptsType(segment.fault, mark.type)).length : 0;
    totals.marks.push(...marks);
    totals[faulty ? 'faultyChances' : 'cleanChances'] += students;
    totals[faulty ? 'caught' : 'falseAlarms'] += flagged;
    return Object.freeze({
      segmentId: segment.id,
      label: segment.label,
      text: segment.text,
      faulty,
      typeName: faulty ? errorTypeById(segment.fault.type).shortName : null,
      repair: faulty ? segment.fault.correction : null,
      flagged,
      catchRate: faulty ? percentOrNull(flagged, students) : null,
      falseAlarmRate: faulty ? null : percentOrNull(flagged, students),
      typeCorrect,
      misjudged: faulty ? students - flagged : flagged,
      ...confidenceSummary(marks, faulty ? flagged : 0)
    });
  });
  const missedTypes = (step) => (step.faulty ? step.flagged - step.typeCorrect : 0);
  // The step the most students judged wrongly, whether they missed a fault or flagged correct
  // work. Wrong types break a tie, then the earlier step.
  const ranked = steps.filter((step) => step.misjudged > 0)
    .sort((a, b) => (b.misjudged - a.misjudged) || (missedTypes(b) - missedTypes(a)));
  return Object.freeze({
    caseId: caseData.id,
    title: caseData.title,
    students,
    unfinished: reports.filter((report) => report.unfinished.has(caseData.id)).length,
    steps: Object.freeze(steps),
    markCount: totals.marks.length,
    catchRate: percentOrNull(totals.caught, totals.faultyChances),
    falseAlarmRate: percentOrNull(totals.falseAlarms, totals.cleanChances),
    ...confidenceSummary(totals.marks, totals.caught),
    reteach: ranked[0] || null
  });
}

export function percentLabel(value) {
  return value === null ? 'n/a' : `${value}%`;
}

export function gapLabel(gap) {
  if (gap === null) return 'n/a';
  if (gap === 0) return '0 points';
  return `${Math.abs(gap)} points ${gap > 0 ? 'over' : 'under'}`;
}

export function reteachHeadline(summary) {
  return summary.reteach ? `Reteach ${summary.reteach.label} tomorrow` : 'No step needs reteaching';
}

export function reteachReason(summary) {
  const step = summary.reteach;
  if (!step) {
    const typeMisses = summary.steps.reduce((sum, item) => sum + (item.faulty ? item.flagged - item.typeCorrect : 0), 0);
    if (typeMisses > 0) {
      return `Every student detected every seeded fault, but ${countLabel(typeMisses, 'mark', 'marks')} named the wrong error type.`;
    }
    return 'Every student detected every seeded fault and named the right error type.';
  }
  const share = `${step.misjudged} of ${countLabel(summary.students, 'student', 'students')}`;
  return step.faulty
    ? `${share} missed this seeded fault. Error type is ${step.typeName}.`
    : `${share} flagged this step, but it is correct.`;
}

function classLabel(synthetic) {
  return synthetic ? SYNTHETIC_CLASS_LABEL : IMPORTED_CLASS_LABEL;
}

// Text that could start a formula is neutralized. A real number keeps its sign, because a gap of
// -12.5 is a value and not an expression.
function classCsvCell(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : escapeCsvCell(value);
}

// The data source fills the first column of every row, so a copied row still says what it is.
export function buildClassCsv(summary, { synthetic = false } = {}) {
  const rows = [[
    'data_source', 'case_title', 'step', 'step_text', 'answer_key', 'students_finished', 'students_flagged',
    'catch_rate_percent', 'false_alarm_rate_percent', 'correct_type_count', 'mean_confidence_percent',
    'overconfidence_gap_points', 'reteach_first'
  ]];
  for (const step of summary.steps) {
    rows.push([
      classLabel(synthetic), summary.title, step.label, step.text, step.faulty ? step.typeName : 'Correct step',
      summary.students, step.flagged, step.catchRate, step.falseAlarmRate, step.faulty ? step.typeCorrect : null,
      step.meanConfidence, step.gap, step === summary.reteach ? 'yes' : 'no'
    ]);
  }
  rows.push([
    classLabel(synthetic), summary.title, 'All steps', '', '', summary.students, summary.markCount,
    summary.catchRate, summary.falseAlarmRate, summary.steps.reduce((sum, step) => sum + step.typeCorrect, 0),
    summary.meanConfidence, summary.gap, ''
  ]);
  return `${rows.map((row) => row.map(classCsvCell).join(',')).join('\n')}\n`;
}

export function buildClassMarkdown(summary, { synthetic = false, generatedAt = '1970-01-01T00:00:00.000Z' } = {}) {
  const cell = (value) => escapeMarkdownCell(neutralizeFormula(value));
  const lines = [
    '# Redpen class summary',
    '',
    `**${classLabel(synthetic)}**`,
    '',
    `Case ${cell(summary.title)}. ${countLabel(summary.students, 'student', 'students')} finished it. Generated ${cell(generatedAt)} in the browser from local files.`,
    '',
    `## ${cell(reteachHeadline(summary))}`,
    '',
    cell(reteachReason(summary))
  ];
  if (summary.reteach) {
    lines.push('', `> ${cell(summary.reteach.text)}`);
    if (summary.reteach.repair) lines.push('', `Reference repair. ${cell(summary.reteach.repair)}`);
  }
  lines.push(
    '',
    '## Steps',
    '',
    '| Step | Answer key | Flagged | Catch rate | False-alarm rate | Mean confidence | Overconfidence gap |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |'
  );
  for (const step of summary.steps) {
    lines.push(`| ${cell(step.label)} | ${step.faulty ? cell(step.typeName) : 'Correct step'} | ${step.flagged} of ${summary.students} | ${percentLabel(step.catchRate)} | ${percentLabel(step.falseAlarmRate)} | ${percentLabel(step.meanConfidence)} | ${gapLabel(step.gap)} |`);
  }
  lines.push(
    `| All steps | | ${countLabel(summary.markCount, 'mark', 'marks')} | ${percentLabel(summary.catchRate)} | ${percentLabel(summary.falseAlarmRate)} | ${percentLabel(summary.meanConfidence)} | ${gapLabel(summary.gap)} |`,
    '',
    'The gap is mean confidence minus the share of marks that were right. Points over means overconfident and points under means underconfident.',
    ''
  );
  return lines.join('\n');
}

export function classFileNames(summary, synthetic, dateStamp) {
  const base = `redpen-${synthetic ? 'synthetic-sample-class' : 'class'}-${summary.caseId}-${dateStamp}`;
  return Object.freeze({ csv: `${base}.csv`, markdown: `${base}.md` });
}

export const RETEACH_DISCUSSION_QUESTION = 'What would you challenge here, and why?';

// Structured data for the Tomorrow's Reteach Card. Every value comes from the summary and the
// case, so the card updates the moment the class or the chosen case changes. Nothing is hardcoded.
// sourcePacket and code are the student-safe source material needed to judge the target step
// without seeing the answer key.
export function buildReteachCardData(summary, caseData, { synthetic = false } = {}) {
  const step = summary.reteach;
  if (!step || !caseData) return null;
  return Object.freeze({
    prompt: caseData.prompt,
    caseTitle: caseData.title,
    stepLabel: step.label,
    stepText: step.text,
    faulty: step.faulty,
    typeName: step.typeName,
    repair: step.repair,
    rateLabel: step.faulty ? 'Catch rate' : 'False-alarm rate',
    rateValue: percentLabel(step.faulty ? step.catchRate : step.falseAlarmRate),
    meanConfidence: percentLabel(step.meanConfidence),
    gap: gapLabel(step.gap),
    misjudged: step.misjudged,
    students: summary.students,
    discussionQuestion: RETEACH_DISCUSSION_QUESTION,
    syntheticLabel: synthetic ? SYNTHETIC_CLASS_LABEL : null,
    sourcePacket: caseData.sourcePacket || [],
    code: caseData.code || null
  });
}

// A classroom-ready Markdown bell-ringer. Plain text only, no em or en dashes, formula-neutralized
// and markup-escaped so a hostile case title or step cannot inject links or scripts. Carries the
// synthetic disclosure whenever the made-up cohort is loaded.
//
// When blind is true (Classroom Projector Mode before Reveal), the output is strictly student-safe:
// it carries only the case prompt, the source packet and code needed to judge the claim, the target
// step text, the discussion question, and the synthetic disclosure. It contains zero answer-key
// material: no catch rate, no miss count, no fault label, no error type, no reference repair.
// When blind is false (after Reveal, or when not projecting), the class blind-spot stat and the
// reference repair are included for the teacher.
export function buildDiscussionPromptMarkdown(summary, caseData, { synthetic = false, blind = false } = {}) {
  const step = summary.reteach;
  if (!step || !caseData) return '';
  const cell = (value) => escapeMarkdownCell(neutralizeFormula(value));
  const lines = [
    '# Tomorrow\'s Reteach: 5-Minute Warm-Up',
    ''
  ];
  if (synthetic) {
    lines.push(`**${SYNTHETIC_CLASS_LABEL}**`, '');
  }
  lines.push(
    `**Case:** ${cell(caseData.title)}`,
    '',
    '## Prompt',
    ''
  );
  lines.push(cell(caseData.prompt), '');
  if (Array.isArray(caseData.sourcePacket) && caseData.sourcePacket.length) {
    lines.push('## Source packet', '');
    for (const source of caseData.sourcePacket) lines.push(`- ${cell(source)}`);
    lines.push('');
  }
  if (typeof caseData.code === 'string' && caseData.code) {
    lines.push('## Code', '', '```', caseData.code, '```', '');
  }
  lines.push(
    `## ${cell(step.label)}`,
    '',
    `> ${cell(step.text)}`,
    ''
  );
  if (!blind) {
    const stat = step.faulty
      ? `${step.misjudged} of ${summary.students} students missed this seeded fault. Catch rate ${percentLabel(step.catchRate)}. Mean confidence ${percentLabel(step.meanConfidence)}.`
      : `${step.misjudged} of ${summary.students} students flagged this correct step. False-alarm rate ${percentLabel(step.falseAlarmRate)}. Mean confidence ${percentLabel(step.meanConfidence)}.`;
    lines.push(
      `**Class blind spot:** ${cell(stat)}`,
      ''
    );
    if (step.faulty && step.repair) {
      lines.push(`**Reference repair:** ${cell(step.repair)}`, '');
    }
  }
  lines.push(
    '## Discussion',
    '',
    RETEACH_DISCUSSION_QUESTION,
    ''
  );
  return lines.join('\n');
}

// A fixed made-up class. Each row says how many of the 24 invented students flag a step, how many
// of those name an accepted type, and roughly how sure they are. It exists to show the desk working.
const SYNTHETIC_STUDENTS = 24;
const SYNTHETIC_CASE_ID = 'algebra-quadratic-audit';
const SYNTHETIC_PATTERN = Object.freeze([
  Object.freeze({ segmentId: 'quad-01', flagged: 1, typed: 0, confidence: 55, stride: 5 }),
  Object.freeze({ segmentId: 'quad-02', flagged: 6, typed: 0, confidence: 86, stride: 7 }),
  Object.freeze({ segmentId: 'quad-03', flagged: 19, typed: 17, confidence: 91, stride: 11 }),
  Object.freeze({ segmentId: 'quad-04', flagged: 14, typed: 11, confidence: 84, stride: 13 }),
  Object.freeze({ segmentId: 'quad-05', flagged: 2, typed: 0, confidence: 62, stride: 17 }),
  Object.freeze({ segmentId: 'quad-06', flagged: 7, typed: 5, confidence: 80, stride: 19 }),
  Object.freeze({ segmentId: 'quad-07', flagged: 4, typed: 0, confidence: 82, stride: 23 })
]);

// The sample goes through the same export and the same reader as real files.
export function syntheticClassReports() {
  const caseData = REDPEN_CASES.find((item) => item.id === SYNTHETIC_CASE_ID);
  return Array.from({ length: SYNTHETIC_STUDENTS }, (_, student) => {
    const at = new Date(Date.UTC(2026, 0, 1, 12, student, 0)).toISOString();
    const annotations = [];
    for (const { segmentId, flagged, typed, confidence, stride } of SYNTHETIC_PATTERN) {
      // Each stride shares no factor with 24, so this visits every student exactly once.
      const place = (student * stride) % SYNTHETIC_STUDENTS;
      if (place >= flagged) continue;
      const { fault } = caseData.segments.find((segment) => segment.id === segmentId);
      const wrongType = ERROR_TYPE_IDS.find((typeId) => !faultAcceptsType(fault, typeId));
      annotations.push({
        id: `synthetic-${student + 1}-${segmentId}`,
        caseId: caseData.id,
        segmentId,
        type: fault && place < typed ? fault.type : wrongType,
        correction: 'Synthetic sample mark.',
        confidence: confidence + ((place % 5) - 2) * 2,
        at,
        source: 'student'
      });
    }
    return buildJsonReport([caseData], {
      studentCode: `synthetic-${String(student + 1).padStart(2, '0')}`,
      annotations,
      completedCases: { [caseData.id]: at }
    }, at);
  });
}
