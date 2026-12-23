export function normalizeCorrectionText(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .toLowerCase()
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

export function correctionWordCount(value) {
  const normalized = normalizeCorrectionText(value);
  return normalized ? normalized.split(' ').length : 0;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function boundedIncludes(text, needle) {
  const flexibleNeedle = needle.split(' ').map(escapeRegExp).join('\\s+');
  return new RegExp(`(^|[^a-z0-9])${flexibleNeedle}(?=$|[^a-z0-9])`).test(text);
}

function compactMathSpacing(value) {
  let result = value;
  let previous = '';
  while (result !== previous) {
    previous = result;
    result = result
      .replace(/(\S)\s+([+\-*/=<>%^])/g, '$1$2')
      .replace(/([+\-*/=<>%^])\s+(\S)/g, '$1$2');
  }
  return result;
}

export function correctionConceptHit(text, concept) {
  const normalized = normalizeCorrectionText(text);
  if (!normalized || !concept) return false;
  return concept.synonyms.some((synonym) => {
    const needle = normalizeCorrectionText(synonym);
    if (!needle) return false;
    if (/[\d%+\-=*/^()π√≤≥<>]/.test(needle)) {
      return boundedIncludes(compactMathSpacing(normalized), compactMathSpacing(needle));
    }
    return boundedIncludes(normalized, needle);
  });
}

// Looks for rubric terms in the student's repair and lists which ones appear. This is a word
// search. It cannot tell a right explanation from a wrong one that uses the same words, so it
// returns counts with no score and no verdict, and nothing in scoring.js reads it.
export function checkKeyConcepts(text, fault) {
  const concepts = fault && Array.isArray(fault.concepts) ? fault.concepts : [];
  const items = concepts.map((concept) => Object.freeze({
    id: concept.id,
    label: concept.label,
    matched: correctionConceptHit(text, concept)
  }));
  return Object.freeze({
    items: Object.freeze(items),
    matchedCount: items.filter((item) => item.matched).length,
    totalCount: items.length,
    wordCount: correctionWordCount(text)
  });
}

export function rubricTermsLabel(matched, total) {
  return total ? `${matched} of ${total}` : 'Not measured';
}
