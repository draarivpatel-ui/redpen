export const ERROR_TYPES = Object.freeze([
  Object.freeze({
    id: 'sign-algebra',
    shortName: 'Sign / algebra',
    name: 'Sign or algebra error',
    color: '#c43d2d',
    description: 'A sign, inverse operation, exponent, factoring, or equivalent-form mistake changes the mathematical meaning.',
    studentCue: 'Check whether each transformation preserves equality, sign, exponent, and direction.'
  }),
  Object.freeze({
    id: 'unit-mismatch',
    shortName: 'Unit mismatch',
    name: 'Unit mismatch',
    color: '#b66a16',
    description: 'Quantities are combined or converted as if incompatible units were interchangeable.',
    studentCue: 'Track units through every operation before trusting the number.'
  }),
  Object.freeze({
    id: 'logical-leap',
    shortName: 'Logical leap',
    name: 'Logical leap',
    color: '#7160a8',
    description: 'A conclusion is asserted without the premise, causal evidence, or intermediate reasoning it needs.',
    studentCue: 'Ask what exactly licenses the move from the previous statement to this one.'
  }),
  Object.freeze({
    id: 'citation-hallucination',
    shortName: 'Citation hallucination',
    name: 'Citation hallucination',
    color: '#24735a',
    description: 'A quotation, source, page, author, or reference is invented, misattributed, or too vague to verify.',
    studentCue: 'Treat every citation as a claim that must identify a real checkable source.'
  }),
  Object.freeze({
    id: 'boundary-error',
    shortName: 'Boundary error',
    name: 'Boundary error',
    color: '#38618f',
    description: 'An endpoint, edge case, domain restriction, inclusive bound, or initial condition is handled incorrectly.',
    studentCue: 'Test the first case, last case, excluded value, and limiting condition.'
  })
]);

export const ERROR_TYPE_IDS = Object.freeze(ERROR_TYPES.map((type) => type.id));

export function isErrorTypeId(value) {
  return ERROR_TYPE_IDS.includes(value);
}

export function errorTypeById(id) {
  return ERROR_TYPES.find((type) => type.id === id) || null;
}

export function errorTypeIndex(id) {
  return ERROR_TYPE_IDS.indexOf(id);
}
