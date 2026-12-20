import test from 'node:test';
import assert from 'node:assert/strict';
import { REDPEN_CASES, getCaseById, getFaultySegments, countFaultsByType } from '../src/cases.js';
import { ERROR_TYPE_IDS } from '../src/taxonomy.js';

const ALL_SEGMENTS = REDPEN_CASES.flatMap((caseData) => caseData.segments.map((segment) => ({ caseData, segment })));
const ALL_FAULTS = ALL_SEGMENTS.filter(({ segment }) => segment.fault);

test('case library contains nine practice cases', () => {
  assert.equal(REDPEN_CASES.length, 9);
});

test('case library seeds exactly twenty seven faults', () => {
  assert.equal(ALL_FAULTS.length, 27);
});

test('case ids are unique stable kebab case identifiers', () => {
  const ids = REDPEN_CASES.map((caseData) => caseData.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
});

test('segment ids are globally unique stable identifiers', () => {
  const ids = ALL_SEGMENTS.map(({ segment }) => segment.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
});

test('getCaseById resolves canonical cases and rejects unknown ids', () => {
  assert.equal(getCaseById('physics-projectile-audit').title, 'Horizontal launch audit');
  assert.equal(getCaseById('missing-case'), null);
});

test('every case has complete student-facing metadata', () => {
  for (const caseData of REDPEN_CASES) {
    assert.ok(caseData.subject.length >= 4, caseData.id);
    assert.ok(caseData.title.length >= 8, caseData.id);
    assert.ok(caseData.difficulty.length >= 4, caseData.id);
    assert.ok(caseData.prompt.length >= 50, caseData.id);
    assert.ok(caseData.learningGoal.length >= 40, caseData.id);
  }
});

test('estimated case durations stay inside the intended short practice range', () => {
  for (const caseData of REDPEN_CASES) {
    assert.ok(Number.isInteger(caseData.estimatedMinutes), caseData.id);
    assert.ok(caseData.estimatedMinutes >= 5 && caseData.estimatedMinutes <= 10, caseData.id);
  }
});

test('each case uses six or seven inspectable segments', () => {
  for (const caseData of REDPEN_CASES) {
    assert.ok(caseData.segments.length >= 6 && caseData.segments.length <= 7, caseData.id);
  }
});

test('each case seeds exactly three faults', () => {
  for (const caseData of REDPEN_CASES) {
    assert.equal(getFaultySegments(caseData).length, 3, caseData.id);
  }
});

test('fault distribution helper counts only valid seeded error types', () => {
  for (const caseData of REDPEN_CASES) {
    const counts = countFaultsByType(caseData);
    assert.equal(Object.values(counts).reduce((sum, count) => sum + count, 0), 3);
    for (const key of Object.keys(counts)) assert.ok(ERROR_TYPE_IDS.includes(key));
  }
});

test('every error type is seeded at least three times across the library', () => {
  const totals = Object.fromEntries(ERROR_TYPE_IDS.map((id) => [id, 0]));
  for (const { segment } of ALL_FAULTS) totals[segment.fault.type] += 1;
  for (const id of ERROR_TYPE_IDS) assert.ok(totals[id] >= 3, `${id} total ${totals[id]}`);
});

test('segment labels are sequential inside every case using the case vocabulary', () => {
  for (const caseData of REDPEN_CASES) {
    const prefix = caseData.segments[0].label.split(' ')[0];
    caseData.segments.forEach((segment, index) => {
      assert.equal(segment.label, `${prefix} ${index + 1}`, `${caseData.id}/${segment.id}`);
    });
  }
});

test('segment kinds come from the small inspectable vocabulary', () => {
  const allowed = new Set(['setup', 'work', 'check', 'answer', 'evidence', 'claim']);
  for (const { caseData, segment } of ALL_SEGMENTS) {
    assert.ok(allowed.has(segment.kind), `${caseData.id}/${segment.id} kind ${segment.kind}`);
  }
});

test('clean segments explicitly carry null faults', () => {
  for (const { caseData, segment } of ALL_SEGMENTS) {
    if (!segment.fault) assert.ok(segment.fault === null || segment.fault === undefined, `${caseData.id}/${segment.id}`);
  }
});

test('each fault has type, explanation, correction, and at least two rubric concepts', () => {
  for (const { caseData, segment } of ALL_FAULTS) {
    assert.ok(ERROR_TYPE_IDS.includes(segment.fault.type), `${caseData.id}/${segment.id}`);
    assert.ok(segment.fault.explanation.length >= 50, `${caseData.id}/${segment.id}`);
    assert.ok(segment.fault.correction.length >= 35, `${caseData.id}/${segment.id}`);
    assert.ok(segment.fault.concepts.length >= 2, `${caseData.id}/${segment.id}`);
  }
});

test('rubric concepts have unique ids, labels, and nonempty synonym lists', () => {
  for (const { caseData, segment } of ALL_FAULTS) {
    const ids = segment.fault.concepts.map((concept) => concept.id);
    assert.equal(new Set(ids).size, ids.length, `${caseData.id}/${segment.id}`);
    for (const concept of segment.fault.concepts) {
      assert.match(concept.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      assert.ok(concept.label.length >= 3);
      assert.ok(concept.synonyms.length >= 2);
      for (const synonym of concept.synonyms) assert.ok(synonym.trim().length > 0);
    }
  }
});

test('source packets contain at least two grounded context lines', () => {
  for (const caseData of REDPEN_CASES) {
    assert.ok(caseData.sourcePacket.length >= 2, caseData.id);
    for (const line of caseData.sourcePacket) assert.ok(line.length >= 25, caseData.id);
  }
});

test('segment prose does not leak the answer key with corrected-answer meta wording', () => {
  for (const caseData of REDPEN_CASES) {
    for (const segment of caseData.segments) {
      assert.ok(!/\bcorrected\b/i.test(segment.text), `${segment.id} leaks corrective meta wording`);
    }
  }
});

test('pedagogical content contains no external web addresses', () => {
  for (const caseData of REDPEN_CASES) {
    const text = JSON.stringify(caseData);
    assert.equal(/https?:\/\//i.test(text), false, caseData.id);
  }
});

test('segment texts are not duplicated inside a case', () => {
  for (const caseData of REDPEN_CASES) {
    const texts = caseData.segments.map((segment) => segment.text);
    assert.equal(new Set(texts).size, texts.length, caseData.id);
  }
});

test('case library records are deeply frozen at their top-level authoring boundaries', () => {
  assert.equal(Object.isFrozen(REDPEN_CASES), true);
  for (const caseData of REDPEN_CASES) {
    assert.equal(Object.isFrozen(caseData), true, caseData.id);
    assert.equal(Object.isFrozen(caseData.segments), true, caseData.id);
    assert.equal(caseData.segments.every((segment) => Object.isFrozen(segment)), true, caseData.id);
  }
});
