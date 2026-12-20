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

function unnegatedCorrectnessClaim(normalized) {
  const pattern = /correct as written|already correct/g;
  for (const match of normalized.matchAll(pattern)) {
    const prefix = normalized.slice(Math.max(0, match.index - 28), match.index);
    if (!/\b(?:not|never|hardly|isn't|aren't|wasn't|weren't|don't|doesn't|didn't)\b[\w\s-]{0,24}$/.test(prefix)) return true;
  }
  return false;
}

export function evaluateCorrection(text, fault) {
  if (!fault || !Array.isArray(fault.concepts) || fault.concepts.length === 0) {
    return Object.freeze({
      score: 0,
      verdict: 'unscored',
      hits: Object.freeze([]),
      missing: Object.freeze([]),
      wordCount: correctionWordCount(text),
      reason: 'The fault has no deterministic correction rubric.'
    });
  }
  const normalized = normalizeCorrectionText(text);
  const hits = fault.concepts.filter((concept) => correctionConceptHit(normalized, concept));
  const missing = fault.concepts.filter((concept) => !hits.includes(concept));
  const wordCount = correctionWordCount(normalized);
  if (!normalized) {
    return Object.freeze({
      score: 0,
      verdict: 'empty',
      hits: Object.freeze([]),
      missing: Object.freeze(missing.map((concept) => concept.label)),
      wordCount,
      reason: 'No correction was written.'
    });
  }
  const conceptFraction = hits.length / fault.concepts.length;
  const specificity = Math.min(1, wordCount / 14);
  const completeness = Math.min(1, normalized.length / 70);
  let score = (0.78 * conceptFraction) + (0.14 * specificity) + (0.08 * completeness);
  let reason = 'The correction is compared against the case rubric.';
  if (/\bnothing wrong\b|\bno error\b|\bno mistake\b/.test(normalized) || unnegatedCorrectnessClaim(normalized)) {
    score = Math.min(score, 0.2);
    reason = 'The text denies that a correction is needed.';
  } else if (hits.length === 0) {
    score = Math.min(score, 0.22);
    reason = 'The required repair concepts were not named.';
  } else if (wordCount < 5) {
    score = Math.min(score, 0.58);
    reason = 'The correction is too compressed to show the repair.';
  }
  score = Math.max(0, Math.min(1, Math.round(score * 1000) / 1000));
  const verdict = score >= 0.8 ? 'strong' : score >= 0.45 ? 'partial' : 'thin';
  return Object.freeze({
    score,
    verdict,
    hits: Object.freeze(hits.map((concept) => concept.label)),
    missing: Object.freeze(missing.map((concept) => concept.label)),
    wordCount,
    reason
  });
}
