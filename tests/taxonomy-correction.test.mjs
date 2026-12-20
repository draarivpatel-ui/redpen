import test from 'node:test';
import assert from 'node:assert/strict';
import { ERROR_TYPES, ERROR_TYPE_IDS, errorTypeById, errorTypeIndex, isErrorTypeId } from '../src/taxonomy.js';
import { normalizeCorrectionText, correctionWordCount, correctionConceptHit, evaluateCorrection } from '../src/correction.js';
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

test('taxonomy contains the five promised error types in display order', () => {
  assert.deepEqual(ERROR_TYPE_IDS, [
    'sign-algebra',
    'unit-mismatch',
    'logical-leap',
    'citation-hallucination',
    'boundary-error'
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
  assert.equal(errorTypeIndex('boundary-error'), 4);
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

test('an embedded numeral repair cannot earn a strong score for the wrong factors', () => {
  const fault = faultBySegment('algebra-quadratic-audit', 'quad-03');
  const wrong = evaluateCorrection('The factors are x-20 and x-30. Expanding them checks the repair.', fault);
  const correct = evaluateCorrection('Use x-2 and x-3, then expand the factors to verify the repair.', fault);
  assert.equal(wrong.missing.includes('correct factorization'), true);
  assert.ok(wrong.score < 0.65, `wrong embedded-numeral correction scored ${wrong.score}`);
  assert.ok(correct.score >= 0.9, `correct correction scored ${correct.score}`);
});

test('regex punctuation in a correction synonym is matched literally', () => {
  const concept = { synonyms: ['x+2'] };
  assert.equal(correctionConceptHit('The term x + 2 belongs here.', concept), true);
  assert.equal(correctionConceptHit('The term x22 belongs here.', concept), false);
});

test('empty correction receives a zero empty verdict with every concept missing', () => {
  const fault = firstFault();
  const result = evaluateCorrection('', fault);
  assert.equal(result.score, 0);
  assert.equal(result.verdict, 'empty');
  assert.equal(result.hits.length, 0);
  assert.equal(result.missing.length, fault.concepts.length);
});

test('a fault without concepts is explicitly unscored', () => {
  const result = evaluateCorrection('anything', { concepts: [] });
  assert.equal(result.score, 0);
  assert.equal(result.verdict, 'unscored');
  assert.match(result.reason, /no deterministic correction rubric/);
});

test('denial language caps the correction score even when concepts appear', () => {
  const fault = firstFault();
  const text = `Nothing wrong here, no error, though ${fault.concepts.map((concept) => concept.synonyms[0]).join(' ')}`;
  const result = evaluateCorrection(text, fault);
  assert.ok(result.score <= 0.2);
  assert.match(result.reason, /denies/);
});

test('text with no rubric concept hit is capped as thin', () => {
  const result = evaluateCorrection('The answer feels wrong and should be checked again carefully.', firstFault());
  assert.ok(result.score <= 0.22);
  assert.equal(result.verdict, 'thin');
});

test('a very compressed correction cannot score as a complete repair', () => {
  const fault = firstFault();
  const result = evaluateCorrection(fault.concepts[0].synonyms[0], fault);
  assert.ok(result.score <= 0.58);
  assert.match(result.reason, /compressed|compared/);
});

test('a negated correctness phrase is not mistaken for a denial', () => {
  const fault = faultBySegment('algebra-quadratic-audit', 'quad-03');
  const result = evaluateCorrection('This is not correct as written. Use x - 2 and x - 3, then expand them to check the signs.', fault);
  assert.ok(result.score >= 0.8, `negated correction scored ${result.score}`);
});

test('partial concept coverage produces a deterministic middle score', () => {
  const fault = firstFault();
  const text = `${fault.concepts[0].synonyms[0]} is the key repair because the written step changes the meaning.`;
  const first = evaluateCorrection(text, fault);
  const second = evaluateCorrection(text, fault);
  assert.deepEqual(first, second);
  assert.ok(first.score > 0.2);
  assert.ok(first.score < 1);
});

test('every reference correction satisfies its own deterministic rubric strongly', () => {
  const weak = [];
  for (const caseData of REDPEN_CASES) {
    for (const segment of caseData.segments) {
      if (!segment.fault) continue;
      const result = evaluateCorrection(segment.fault.correction, segment.fault);
      if (result.score < 0.9) weak.push(`${caseData.id}/${segment.id}:${result.score}`);
    }
  }
  assert.deepEqual(weak, []);
});

test('evaluateCorrection returns frozen result arrays and does not mutate the fault', () => {
  const fault = firstFault();
  const before = JSON.stringify(fault);
  const result = evaluateCorrection(fault.correction, fault);
  assert.equal(JSON.stringify(fault), before);
  assert.equal(Object.isFrozen(result.hits), true);
  assert.equal(Object.isFrozen(result.missing), true);
});
