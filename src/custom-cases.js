import { ERROR_TYPE_IDS, errorTypeById } from './taxonomy.js';

// A teacher-written case travels as plain data in one portable shape. Every way in (the form, a
// file, a link, and browser storage) goes through validateCustomCase, so nothing reaches the
// worksheet that did not pass the same rules.
export const CUSTOM_CASE_SCHEMA = 'redpen-case/v1';
export const CUSTOM_LIBRARY_SCHEMA = 'redpen-custom-cases/v1';
export const CUSTOM_CASES_KEY = 'redpen.custom-cases.v1';
export const CASE_HASH_PREFIX = '#case=';

export const CUSTOM_CASE_LIMITS = Object.freeze({
  title: 80,
  subject: 40,
  prompt: 1200,
  stepText: 600,
  repair: 800,
  term: 60,
  terms: 8,
  minSteps: 3,
  maxSteps: 10,
  savedCases: 30,
  fileBytes: 100000,
  hashChars: 8000
});

// Control characters and invisible text-direction overrides are removed, because they can make a
// step read differently from what it stores. Line breaks survive only in multiline fields.
function cleanAuthoredText(value, multiline) {
  const text = value
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/(?!\n)[\p{Cc}\p{Cs}]/gu, '')
    .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
  return (multiline ? text : text.replace(/\s+/g, ' ')).trim();
}

function isPlainRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Returns { ok, value, errors }. Each error carries the path of its field so the form can point at
// it. Unknown fields are errors, so a mistyped or tampered file never loads halfway.
export function validateCustomCase(raw) {
  const errors = [];
  const fail = (path, message) => errors.push(Object.freeze({ path, message }));
  const rejectUnknownKeys = (record, allowed, path) => {
    for (const key of Object.keys(record)) {
      if (!allowed.includes(key)) fail(path, `Unknown field ${key.slice(0, 40)}.`);
    }
  };
  const readText = (value, path, label, limit, multiline = false) => {
    if (typeof value !== 'string') {
      fail(path, `${label} must be text.`);
      return '';
    }
    const text = cleanAuthoredText(value, multiline);
    if (!text) fail(path, `${label} is required.`);
    else if (text.length > limit) fail(path, `${label} must be ${limit} characters or fewer.`);
    return text;
  };

  if (!isPlainRecord(raw)) {
    fail('', 'This is not a Redpen case.');
    return Object.freeze({ ok: false, value: null, errors: Object.freeze(errors) });
  }
  if (raw.schema !== CUSTOM_CASE_SCHEMA) fail('schema', `The case must use the ${CUSTOM_CASE_SCHEMA} format.`);
  rejectUnknownKeys(raw, ['schema', 'title', 'subject', 'prompt', 'steps'], '');
  const title = readText(raw.title, 'title', 'Title', CUSTOM_CASE_LIMITS.title);
  const subject = readText(raw.subject, 'subject', 'Subject', CUSTOM_CASE_LIMITS.subject);
  const prompt = readText(raw.prompt, 'prompt', 'Prompt', CUSTOM_CASE_LIMITS.prompt, true);
  const { minSteps, maxSteps } = CUSTOM_CASE_LIMITS;
  const steps = [];
  if (!Array.isArray(raw.steps) || raw.steps.length < minSteps || raw.steps.length > maxSteps) {
    fail('steps', `A case needs ${minSteps} to ${maxSteps} steps.`);
  } else {
    raw.steps.forEach((step, index) => {
      const path = `steps.${index}`;
      const name = `Step ${index + 1}`;
      if (!isPlainRecord(step)) {
        fail(path, `${name} is not a valid step.`);
        return;
      }
      rejectUnknownKeys(step, ['text', 'fault'], path);
      const text = readText(step.text, `${path}.text`, name, CUSTOM_CASE_LIMITS.stepText, true);
      if (step.fault === null || step.fault === undefined) {
        steps.push(Object.freeze({ text, fault: null }));
        return;
      }
      if (!isPlainRecord(step.fault)) {
        fail(`${path}.fault`, `${name} has an invalid fault.`);
        return;
      }
      const { type, acceptedType = null, repair, terms = [] } = step.fault;
      rejectUnknownKeys(step.fault, ['type', 'acceptedType', 'repair', 'terms'], `${path}.fault`);
      if (!ERROR_TYPE_IDS.includes(type)) fail(`${path}.fault.type`, `${name} needs an error type.`);
      if (acceptedType !== null && !ERROR_TYPE_IDS.includes(acceptedType)) {
        fail(`${path}.fault.acceptedType`, `${name} has an unknown second error type.`);
      } else if (acceptedType !== null && acceptedType === type) {
        fail(`${path}.fault.acceptedType`, `${name} needs a second type that differs from the first.`);
      }
      const cleanRepair = readText(repair, `${path}.fault.repair`, `${name} reference repair`, CUSTOM_CASE_LIMITS.repair, true);
      const cleanTerms = [];
      if (!Array.isArray(terms) || terms.some((term) => typeof term !== 'string')) {
        fail(`${path}.fault.terms`, `${name} rubric terms must be a list of text.`);
      } else {
        const seen = new Set();
        for (const term of terms) {
          const cleanTerm = cleanAuthoredText(term, false);
          if (!cleanTerm || seen.has(cleanTerm.toLowerCase())) continue;
          seen.add(cleanTerm.toLowerCase());
          cleanTerms.push(cleanTerm);
        }
        if (cleanTerms.length > CUSTOM_CASE_LIMITS.terms) fail(`${path}.fault.terms`, `${name} can list up to ${CUSTOM_CASE_LIMITS.terms} rubric terms.`);
        if (cleanTerms.some((term) => term.length > CUSTOM_CASE_LIMITS.term)) fail(`${path}.fault.terms`, `Each rubric term must be ${CUSTOM_CASE_LIMITS.term} characters or fewer.`);
      }
      steps.push(Object.freeze({
        text,
        fault: Object.freeze({ type, acceptedType, repair: cleanRepair, terms: Object.freeze(cleanTerms) })
      }));
    });
    // With no clean step left, marking everything would be a perfect answer.
    if (steps.length === raw.steps.length && steps.every((step) => step.fault)) {
      fail('steps', 'Leave at least one step correct, so marking every step is never the perfect answer.');
    }
  }
  if (errors.length) return Object.freeze({ ok: false, value: null, errors: Object.freeze(errors) });
  const value = Object.freeze({ schema: CUSTOM_CASE_SCHEMA, title, subject, prompt, steps: Object.freeze(steps) });
  return Object.freeze({ ok: true, value, errors: Object.freeze([]) });
}

// The compact form lists fields in a fixed order and names error types by their taxonomy position.
function compactCase(value) {
  return JSON.stringify([value.title, value.subject, value.prompt, value.steps.map(({ text, fault }) => (
    fault
      ? [text, ERROR_TYPE_IDS.indexOf(fault.type), ERROR_TYPE_IDS.indexOf(fault.acceptedType), fault.repair, fault.terms]
      : [text]
  ))]);
}

function expandCompactCase(list) {
  if (!Array.isArray(list) || list.length !== 4 || !Array.isArray(list[3])) return null;
  const steps = [];
  for (const step of list[3]) {
    if (!Array.isArray(step) || ![1, 5].includes(step.length)) return null;
    if (step.length === 1) {
      steps.push({ text: step[0], fault: null });
      continue;
    }
    const [text, type, accepted, repair, terms] = step;
    if (!ERROR_TYPE_IDS[type] || (accepted !== -1 && !ERROR_TYPE_IDS[accepted])) return null;
    steps.push({ text, fault: { type: ERROR_TYPE_IDS[type], acceptedType: accepted === -1 ? null : ERROR_TYPE_IDS[accepted], repair, terms } });
  }
  return { schema: CUSTOM_CASE_SCHEMA, title: list[0], subject: list[1], prompt: list[2], steps };
}

function hash53(text, seed) {
  let first = 0xdeadbeef ^ seed;
  let second = 0x41c6ce57 ^ seed;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507) ^ Math.imul(second ^ (second >>> 13), 3266489909);
  second = Math.imul(second ^ (second >>> 16), 2246822507) ^ Math.imul(first ^ (first >>> 13), 3266489909);
  return (4294967296 * (2097151 & second) + (first >>> 0)).toString(16).padStart(14, '0');
}

// A content fingerprint. It catches damage and names a case. It is not a security signature.
export function contentDigest(text) {
  return `${hash53(text, 0)}${hash53(text, 7919)}`;
}

// The id comes from the content, so the same case gets the same id in every browser and reports
// from different students line up. A changed answer key gives a new id, as in the built-in library.
export function customCaseId(value) {
  return `custom-${contentDigest(compactCase(value))}`;
}

export function isCustomCaseId(caseId) {
  return typeof caseId === 'string' && caseId.startsWith('custom-');
}

// Turns a validated portable case into the same record shape the built-in library uses, so the
// worksheet, the scoring engine, and the exports need no special path.
export function toPracticeCase(value) {
  const id = customCaseId(value);
  return Object.freeze({
    id,
    subject: value.subject,
    title: value.title,
    difficulty: 'Custom',
    estimatedMinutes: value.steps.length,
    prompt: value.prompt,
    learningGoal: '',
    sourcePacket: Object.freeze([]),
    segments: Object.freeze(value.steps.map(({ text, fault }, index) => Object.freeze({
      id: `${id}-step-${index + 1}`,
      label: `Step ${index + 1}`,
      kind: 'work',
      text,
      fault: fault && Object.freeze({
        type: fault.type,
        acceptedTypes: Object.freeze(fault.acceptedType ? [fault.acceptedType] : []),
        correction: fault.repair,
        explanation: errorTypeById(fault.type).description,
        concepts: Object.freeze(fault.terms.map((term, position) => Object.freeze({
          id: `term-${position + 1}`,
          label: term,
          synonyms: Object.freeze([term])
        })))
      })
    })))
  });
}

function rejectedCase(message) {
  return Object.freeze({ ok: false, value: null, errors: Object.freeze([Object.freeze({ path: '', message })]) });
}

export function serializeCaseFile(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function parseCaseFile(text) {
  if (typeof text !== 'string' || text.length > CUSTOM_CASE_LIMITS.fileBytes) return rejectedCase('This file is too large to be a Redpen case.');
  try {
    return validateCustomCase(JSON.parse(text));
  } catch (_) {
    return rejectedCase('This file is not valid JSON.');
  }
}

export function caseFileName(value) {
  const slug = value.title.normalize('NFKD').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 48);
  return `redpen-case-${slug || 'custom'}.json`;
}

// #case=1.<digest>.<payload>, where the payload is base64url over UTF-8. Returns null when the case
// is too long for a link that survives being pasted around. The payload is encoded, not secret.
export function encodeCaseHash(value) {
  const compact = compactCase(value);
  let binary = '';
  for (const byte of new TextEncoder().encode(compact)) binary += String.fromCharCode(byte);
  const payload = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hash = `${CASE_HASH_PREFIX}1.${contentDigest(compact)}.${payload}`;
  return hash.length > CUSTOM_CASE_LIMITS.hashChars ? null : hash;
}

export function decodeCaseHash(hash) {
  if (typeof hash !== 'string' || !hash.startsWith(CASE_HASH_PREFIX)) return rejectedCase('This link does not hold a Redpen case.');
  if (hash.length > CUSTOM_CASE_LIMITS.hashChars) return rejectedCase('This case link is too long to load.');
  const match = /^1\.([0-9a-f]{28})\.([A-Za-z0-9_-]+)$/.exec(hash.slice(CASE_HASH_PREFIX.length));
  const damaged = 'This case link is incomplete or damaged. Ask for the link again.';
  if (!match) return rejectedCase(damaged);
  try {
    const binary = atob(match[2].replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const compact = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (contentDigest(compact) !== match[1]) return rejectedCase(damaged);
    const expanded = expandCompactCase(JSON.parse(compact));
    if (!expanded) return rejectedCase(damaged);
    return validateCustomCase(expanded);
  } catch (_) {
    return rejectedCase(damaged);
  }
}

// A saved entry remembers whether it was written here. Only a case written here can be reopened
// in the form, because the form shows the answer key.
export function createCustomEntry(value, origin) {
  return Object.freeze({ id: customCaseId(value), origin: origin === 'authored' ? 'authored' : 'shared', value });
}

export function loadCustomEntries(storage, key = CUSTOM_CASES_KEY) {
  try {
    const record = JSON.parse(storage.getItem(key));
    if (!isPlainRecord(record) || record.schema !== CUSTOM_LIBRARY_SCHEMA || !Array.isArray(record.cases)) return [];
    const entries = new Map();
    for (const item of record.cases) {
      const result = validateCustomCase(item?.case);
      if (!result.ok) continue;
      const entry = createCustomEntry(result.value, item.origin);
      if (!entries.has(entry.id) && entries.size < CUSTOM_CASE_LIMITS.savedCases) entries.set(entry.id, entry);
    }
    return Array.from(entries.values());
  } catch (_) {
    return [];
  }
}

function writeCustomEntries(storage, entries, key) {
  storage.setItem(key, JSON.stringify({
    schema: CUSTOM_LIBRARY_SCHEMA,
    cases: entries.map((entry) => ({ origin: entry.origin, case: entry.value }))
  }));
}

// Both edits read the stored list again first, so a case saved in another tab is never overwritten.
// Adding a case that is already there keeps one copy. Returns false when the library is full.
export function addCustomEntry(storage, entry, key = CUSTOM_CASES_KEY) {
  const entries = loadCustomEntries(storage, key);
  const existing = entries.findIndex((item) => item.id === entry.id);
  if (existing !== -1) {
    if (entry.origin !== 'authored' || entries[existing].origin === 'authored') return true;
    entries[existing] = entry;
  } else {
    if (entries.length >= CUSTOM_CASE_LIMITS.savedCases) return false;
    entries.push(entry);
  }
  writeCustomEntries(storage, entries, key);
  return true;
}

export function removeCustomEntry(storage, caseId, key = CUSTOM_CASES_KEY) {
  writeCustomEntries(storage, loadCustomEntries(storage, key).filter((entry) => entry.id !== caseId), key);
}

// Deleting a case takes its marks, its completion, and its place in the history with it.
export function removeCaseFromProgress(progress, caseId, fallbackCaseId) {
  const completedCases = { ...progress.completedCases };
  delete completedCases[caseId];
  return {
    ...progress,
    activeCaseId: progress.activeCaseId === caseId ? fallbackCaseId : progress.activeCaseId,
    annotations: progress.annotations.filter((annotation) => annotation.caseId !== caseId),
    completedCases,
    completionOrder: (progress.completionOrder || []).filter((id) => id !== caseId)
  };
}

export const EXAMPLE_CUSTOM_CASE = Object.freeze({
  schema: CUSTOM_CASE_SCHEMA,
  title: 'Linear equation warm-up',
  subject: 'Algebra',
  prompt: 'An AI assistant solved 3(x - 4) = 2x + 5 for x. Grade the response as written.',
  steps: Object.freeze([
    Object.freeze({ text: 'Distribute the 3 to get 3x - 12 = 2x + 5.', fault: null }),
    Object.freeze({ text: 'Subtract 2x from both sides to get x - 12 = 5.', fault: null }),
    Object.freeze({
      text: 'Subtract 12 from both sides to get x = -7.',
      fault: Object.freeze({
        type: 'sign-algebra',
        acceptedType: null,
        repair: 'Undo the subtraction with the inverse operation. Add 12 to both sides, so x = 17.',
        terms: Object.freeze(['add 12', 'x = 17'])
      })
    }),
    Object.freeze({
      text: 'Every linear equation has exactly one solution, so this answer does not need to be checked.',
      fault: Object.freeze({
        type: 'logical-leap',
        acceptedType: 'conceptual-confusion',
        repair: 'Some linear equations have no solution or infinitely many. Even one candidate must be substituted into 3(x - 4) = 2x + 5 to check it.',
        terms: Object.freeze(['substitute', 'no solution'])
      })
    })
  ])
});
