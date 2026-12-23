import test from 'node:test';
import assert from 'node:assert/strict';
import { ERROR_TYPES, ERROR_TYPE_IDS, errorTypeById, errorTypeIndex, isErrorTypeId } from '../src/taxonomy.js';
import { normalizeCorrectionText, correctionWordCount, correctionConceptHit, checkKeyConcepts, rubricTermsLabel } from '../src/correction.js';
import { REDPEN_CASES } from '../src/cases.js';

function faultBySegment(caseId, segmentId) {
  const caseData = REDPEN_CASES.find((item) => item.id === caseId);
  const segment = caseData && caseData.segments.find((item) => item.id === segmentId);
  if (!segment || !segment.fault) throw new Error('test fixture fault missing');
  return segment.fault;
}

function firstFault() {
  for (const caseData of REDPEN_CASES) {
    const segment = caseData.segments.find((item) => item.fault);
    if (segment) return segment.fault;
  }
  throw new Error('test fixture has no fault');
}

test('taxonomy contains the six error types in display order', () => {
  assert.deepEqual(ERROR_TYPE_IDS, [
    'sign-algebra',
    'unit-mismatch',
    'logical-leap',
    'citation-hallucination',
    'boundary-error',
    'conceptual-confusion'
  ]);
});

test('taxonomy ids are unique lowercase kebab case identifiers', () => {
  assert.equal(new Set(ERROR_TYPE_IDS).size, ERROR_TYPE_IDS.length);
  for (const id of ERROR_TYPE_IDS) assert.match(id, /^[a-z]+(?:-[a-z]+)*$/);
});

test('every error type carries complete student-facing copy', () => {
  for (const type of ERROR_TYPES) {
    assert.ok(type.shortName.length >= 5);
    assert.ok(type.name.length >= 5);
    assert.ok(type.description.length >= 40);
    assert.ok(type.studentCue.length >= 35);
  }
});

test('error type colors are distinct hex colors', () => {
  const colors = ERROR_TYPES.map((type) => type.color);
  assert.equal(new Set(colors).size, colors.length);
  for (const color of colors) assert.match(color, /^#[0-9a-f]{6}$/i);
});

test('errorTypeById resolves a valid type and rejects an unknown type', () => {
  assert.equal(errorTypeById('unit-mismatch').shortName, 'Unit mismatch');
  assert.equal(errorTypeById('not-a-type'), null);
});

test('errorTypeIndex follows taxonomy order and reports missing ids', () => {
  assert.equal(errorTypeIndex('sign-algebra'), 0);
  assert.equal(errorTypeIndex('conceptual-confusion'), 5);
  assert.equal(errorTypeIndex('missing'), -1);
});

test('isErrorTypeId accepts only canonical ids', () => {
  assert.equal(isErrorTypeId('logical-leap'), true);
  assert.equal(isErrorTypeId('Logical leap'), false);
  assert.equal(isErrorTypeId(''), false);
});

test('taxonomy arrays and records are frozen against accidental runtime edits', () => {
  assert.equal(Object.isFrozen(ERROR_TYPES), true);
  assert.equal(Object.isFrozen(ERROR_TYPE_IDS), true);
  assert.equal(ERROR_TYPES.every((type) => Object.isFrozen(type)), true);
});

test('normalizeCorrectionText canonicalizes Unicode punctuation, case, and whitespace', () => {
  assert.equal(normalizeCorrectionText('  “Plus”   x\u2014y   CAFÉ  '), '"plus" x-y cafe');
});

test('correctionWordCount counts normalized words and handles empty input', () => {
  assert.equal(correctionWordCount('one two   three'), 3);
  assert.equal(correctionWordCount('   '), 0);
  assert.equal(correctionWordCount(null), 0);
});

test('correctionConceptHit matches a rubric synonym case insensitively', () => {
  const concept = { synonyms: ['Factor of 100'] };
  assert.equal(correctionConceptHit('Convert with a factor of 100 here.', concept), true);
  assert.equal(correctionConceptHit('No matching repair language.', concept), false);
});

test('symbolic correction synonyms match across ordinary operator spacing', () => {
  const concept = { synonyms: ['x-2'] };
  assert.equal(correctionConceptHit('Use x - 2 and then verify the factors.', concept), true);
});

test('symbolic correction synonyms do not match inside larger numerals', () => {
  const concept = { synonyms: ['x-2'] };
  assert.equal(correctionConceptHit('The incorrect factors are x-20 and x-2000.', concept), false);
});

test('natural language correction synonyms require word boundaries', () => {
  const concept = { synonyms: ['positive'] };
  assert.equal(correctionConceptHit('The value is positive.', concept), true);
  assert.equal(correctionConceptHit('The value is positively large.', concept), false);
});

test('an embedded numeral does not count as the corrected factor', () => {
  const fault = faultBySegment('algebra-quadratic-audit', 'quad-03');
  const matched = (text) => checkKeyConcepts(text, fault).items.filter((item) => item.matched).map((item) => item.id);
  assert.deepEqual(matched('The factors are x-20 and x-30. Expanding them checks the repair.'), ['expansion-check']);
  assert.deepEqual(matched('Use x-2 and x-3, then expand the factors.'), ['correct-factorization', 'expansion-check']);
});

test('regex punctuation in a correction synonym is matched literally', () => {
  const concept = { synonyms: ['x+2'] };
  assert.equal(correctionConceptHit('The term x + 2 belongs here.', concept), true);
  assert.equal(correctionConceptHit('The term x22 belongs here.', concept), false);
});

test('the checklist reports matched terms and carries no score or verdict', () => {
  const fault = firstFault();
  const result = checkKeyConcepts(fault.correction, fault);
  assert.deepEqual(Object.keys(result).sort(), ['items', 'matchedCount', 'totalCount', 'wordCount']);
  for (const item of result.items) assert.deepEqual(Object.keys(item).sort(), ['id', 'label', 'matched']);
  assert.doesNotMatch(JSON.stringify(result), /strong|partial|thin|score/);
});

test('an empty repair or a fault without concepts matches nothing', () => {
  const fault = firstFault();
  assert.equal(checkKeyConcepts('', fault).matchedCount, 0);
  assert.equal(checkKeyConcepts(null, fault).totalCount, fault.concepts.length);
  assert.deepEqual(checkKeyConcepts('anything', { concepts: [] }).items, []);
  assert.equal(checkKeyConcepts('anything', null).totalCount, 0);
});

test('the known limit is real: a wrong repair can match every term and a right paraphrase can match none', () => {
  const fault = faultBySegment('physics-projectile-audit', 'proj-05');
  const wrong = checkKeyConcepts('Horizontal velocity cancels gravity because the vertical acceleration is weaker.', fault);
  assert.equal(wrong.matchedCount, wrong.totalCount);
  const paraphrase = checkKeyConcepts('Moving sideways has no effect on how quickly the ball drops.', fault);
  assert.equal(paraphrase.matchedCount, 0);
});

test('rubric term counts read as plain counts', () => {
  assert.equal(rubricTermsLabel(1, 2), '1 of 2');
  assert.equal(rubricTermsLabel(0, 0), 'Not measured');
});

test('every reference repair contains its own key concepts', () => {
  const incomplete = [];
  for (const caseData of REDPEN_CASES) {
    for (const segment of caseData.segments) {
      if (!segment.fault) continue;
      const result = checkKeyConcepts(segment.fault.correction, segment.fault);
      if (result.matchedCount < result.totalCount) incomplete.push(`${caseData.id}/${segment.id}`);
    }
  }
  assert.deepEqual(incomplete, []);
});

test('checkKeyConcepts returns frozen results and does not mutate the fault', () => {
  const fault = firstFault();
  const before = JSON.stringify(fault);
  const result = checkKeyConcepts(fault.correction, fault);
  assert.equal(JSON.stringify(fault), before);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.items), true);
});
