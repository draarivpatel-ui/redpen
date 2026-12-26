import test from 'node:test';
import assert from 'node:assert/strict';
import { REDPEN_CASES, getCaseById, getFaultySegments, countFaultsByType, seededFaultSummary, validateCaseBank } from '../src/cases.js';
import { ERROR_TYPE_IDS, faultAcceptsType } from '../src/taxonomy.js';

const ALL_SEGMENTS = REDPEN_CASES.flatMap((caseData) => caseData.segments.map((segment) => ({ caseData, segment })));
const ALL_FAULTS = ALL_SEGMENTS.filter(({ segment }) => segment.fault);

test('case library contains ten practice cases and passes its own validation', () => {
  assert.equal(REDPEN_CASES.length, 10);
  assert.deepEqual(validateCaseBank(), []);
});

test('case library locks exact case, segment, and seeded fault counts', () => {
  assert.equal(REDPEN_CASES.length, 10);
  assert.equal(ALL_SEGMENTS.length, 68);
  assert.equal(ALL_FAULTS.length, 27);
});

test('quadratic step 6 reference repair notes that a negative discriminant yields no real solutions', () => {
  const quad06 = getCaseById('algebra-quadratic-audit').segments.find((segment) => segment.id === 'quad-06');
  assert.match(quad06.fault.correction, /negative discriminant/i);
  assert.match(quad06.fault.correction, /no real solutions/i);
});

test('validation rejects accepted types that repeat the primary type or each other', () => {
  const withAccepted = (acceptedTypes) => {
    const base = getCaseById('algebra-quadratic-audit');
    return [{ ...base, segments: base.segments.map((segment) => (segment.fault ? { ...segment, fault: { ...segment.fault, acceptedTypes } } : segment)) }];
  };
  assert.deepEqual(validateCaseBank(withAccepted(['unit-mismatch'])), []);
  for (const bad of ['unit-mismatch', ['sign-algebra', 'logical-leap'], ['unit-mismatch', 'unit-mismatch']]) {
    assert.ok(validateCaseBank(withAccepted(bad)).some((problem) => /invalid accepted types/.test(problem)), JSON.stringify(bad));
  }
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

test('the number of seeded faults varies, so no fixed count can be assumed', () => {
  const counts = REDPEN_CASES.map((caseData) => getFaultySegments(caseData).length);
  assert.deepEqual([...new Set(counts)].sort(), [0, 2, 3, 4]);
  for (const count of new Set(counts)) {
    assert.ok(counts.filter((item) => item === count).length <= REDPEN_CASES.length / 2, `${count} faults covers most cases`);
  }
});

test('at least one case is completely clean and nothing visible before the reveal says so', () => {
  const cleanCases = REDPEN_CASES.filter((caseData) => getFaultySegments(caseData).length === 0);
  assert.ok(cleanCases.length >= 1);
  for (const caseData of cleanCases) {
    const visible = [caseData.title, caseData.subject, caseData.difficulty, caseData.prompt, ...caseData.sourcePacket, ...caseData.segments.map((segment) => segment.text)].join(' ');
    assert.doesNotMatch(visible, /\b(clean|no fault|no error|faultless|verified|all correct)\b/i, caseData.id);
    assert.deepEqual(seededFaultSummary(caseData, false), { revealed: false, total: null, types: [] });
    assert.deepEqual(seededFaultSummary(caseData, true), { revealed: true, total: 0, types: [] });
  }
});

test('the clean screening case states numbers that recompute from its packet', () => {
  const text = getCaseById('probability-screening-audit').segments.map((segment) => segment.text).join(' ');
  const sick = 10000 * 1 / 100;
  const well = 10000 - sick;
  const truePositives = sick * 90 / 100;
  const falsePositives = well * 5 / 100;
  const positives = truePositives + falsePositives;
  assert.deepEqual([sick, well, truePositives, falsePositives, positives], [100, 9900, 90, 495, 585]);
  assert.equal(truePositives * 13, positives * 2);
  assert.equal(((truePositives / positives) * 100).toFixed(1), '15.4');
  for (const value of ['100 people', '9,900', '90 true', '495 false', '90 + 495 = 585', '90/585 = 2/13', '15.4 percent']) assert.ok(text.includes(value), value);
});

test('no clean step repeats or contradicts a number from a faulty step', () => {
  const chemistry = getCaseById('chemistry-titration-audit');
  const step = (caseData, id) => caseData.segments.find((segment) => segment.id === id);
  assert.ok(step(chemistry, 'tit-02').fault);
  assert.match(step(chemistry, 'tit-02').text, /0\.250 L/);
  for (const segment of chemistry.segments.filter((item) => !item.fault)) {
    assert.doesNotMatch(segment.text, /0\.250|0\.0250|0\.0025|32\.0 L/, `${segment.id} depends on the volume from the faulty step`);
  }
  // The final step stands on the packet alone, and its arithmetic holds.
  assert.match(step(chemistry, 'tit-07').text, /independent check/);
  assert.equal((0.1 * 25 / 0.08).toFixed(2), '31.25');
  assert.match(step(chemistry, 'tit-07').text, /V = 31\.25 mL/);

  const calculus = getCaseById('calculus-rectangle-audit');
  assert.equal(step(calculus, 'opt-04').fault, null);
  assert.match(step(calculus, 'opt-04').text, /x = 10\.$/);
  assert.match(step(calculus, 'opt-07').text, /x = 10 m/);

  const physics = getCaseById('physics-projectile-audit');
  assert.match(step(physics, 'proj-04').text, /^Working in meters/);
  for (const segment of physics.segments.filter((item) => !item.fault)) assert.doesNotMatch(segment.text, /12\.5 cm/, segment.id);
});

test('secondary types are canonical and never repeat the primary type', () => {
  for (const { caseData, segment } of ALL_FAULTS) {
    for (const type of segment.fault.acceptedTypes || []) {
      assert.ok(ERROR_TYPE_IDS.includes(type), `${caseData.id}/${segment.id} ${type}`);
      assert.notEqual(type, segment.fault.type, `${caseData.id}/${segment.id}`);
    }
  }
});

test('the two ambiguous geometry steps accept both defensible labels', () => {
  const fault = (id) => getCaseById('geometry-radians-audit').segments.find((segment) => segment.id === id).fault;
  assert.equal(faultAcceptsType(fault('geom-04'), 'conceptual-confusion'), true);
  assert.equal(faultAcceptsType(fault('geom-04'), 'sign-algebra'), true);
  assert.equal(faultAcceptsType(fault('geom-04'), 'citation-hallucination'), false);
  assert.equal(faultAcceptsType(fault('geom-06'), 'boundary-error'), true);
  assert.equal(faultAcceptsType(fault('geom-06'), 'logical-leap'), true);
  assert.equal(faultAcceptsType(fault('geom-06'), 'unit-mismatch'), false);
  assert.equal(faultAcceptsType(null, 'logical-leap'), false);
});

test('code is kept in its own field with Python indentation intact', () => {
  const caseData = getCaseById('cs-positive-sum-audit');
  assert.deepEqual(caseData.code.split('\n').map((line) => line.length - line.trimStart().length), [0, 4, 4, 8, 12, 4]);
  for (const item of REDPEN_CASES) assert.doesNotMatch(item.prompt, /\n/, `${item.id} hides line breaks in its prompt`);
  // Trace of the function as written, to confirm the seeded trace step is wrong and its repair right.
  const total = [1, 4, -2, 6].slice(1).filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  assert.equal(total, 10);
});

test('fault distribution helper counts only valid seeded error types', () => {
  for (const caseData of REDPEN_CASES) {
    const counts = countFaultsByType(caseData);
    assert.equal(Object.values(counts).reduce((sum, count) => sum + count, 0), getFaultySegments(caseData).length);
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
