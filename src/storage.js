import { ERROR_TYPE_IDS } from './taxonomy.js';

export const REDPEN_STORAGE_KEY = 'redpen.progress.v1';
export const REDPEN_PROGRESS_SCHEMA = 'redpen-progress/v1';

export function createEmptyProgress(now = '1970-01-01T00:00:00.000Z') {
  return {
    schema: REDPEN_PROGRESS_SCHEMA,
    version: 1,
    updatedAt: now,
    activeCaseId: null,
    theme: null,
    studentCode: '',
    annotations: [],
    completedCases: {},
    completionOrder: [],
    demoRuns: 0
  };
}

function validTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

// Strips path separators and any leading spreadsheet-formula prefix. The formula check repeats
// until no leading = + - @ or tab/CR/LF survives, so multi-character prefixes like "==cmd" or
// "  \t=cmd" are fully neutralized rather than losing only their first character. Strict finite
// numbers and ordinary text pass through unchanged.
export function sanitizeStudentCode(value) {
  if (typeof value !== 'string') return '';
  let text = value.replace(/[\\/:*?"<>|]/g, '');
  let previous = '';
  while (previous !== text) {
    previous = text;
    text = text.replace(/^[\s\t\r\n]*[=+\-@][\s\t\r\n]*/, '');
  }
  return text.slice(0, 64).trim();
}

export function normalizeAnnotationRecord(value, cases = null) {
  if (!value || typeof value !== 'object') return null;
  const caseId = typeof value.caseId === 'string' ? value.caseId : '';
  const segmentId = typeof value.segmentId === 'string' ? value.segmentId : '';
  const type = typeof value.type === 'string' ? value.type : '';
  if (!caseId || !segmentId || !ERROR_TYPE_IDS.includes(type)) return null;
  if (Array.isArray(cases)) {
    const caseData = cases.find((item) => item.id === caseId);
    if (!caseData || !caseData.segments.some((segment) => segment.id === segmentId)) return null;
  }
  const correction = typeof value.correction === 'string' ? value.correction.slice(0, 4000) : '';
  // Confidence is clamped to the 50-100 domain the form offers, so a legacy or hand-edited
  // record below 50 is normalized up to the floor rather than accepted into scoring.
  const confidenceNumber = Number(value.confidence);
  const confidence = Number.isFinite(confidenceNumber) ? Math.max(50, Math.min(100, Math.round(confidenceNumber))) : 60;
  const at = validTimestamp(value.at) ? new Date(value.at).toISOString() : '1970-01-01T00:00:00.000Z';
  const source = value.source === 'demo' ? 'demo' : 'student';
  const id = typeof value.id === 'string' && value.id.length <= 160 ? value.id : `${caseId}:${segmentId}:${at}`;
  return Object.freeze({ id, caseId, segmentId, type, correction, confidence, at, source });
}

export function normalizeProgressRecord(raw, cases = null) {
  const empty = createEmptyProgress();
  if (!raw || typeof raw !== 'object') return empty;
  const progress = createEmptyProgress(validTimestamp(raw.updatedAt) ? new Date(raw.updatedAt).toISOString() : empty.updatedAt);
  if (raw.theme === 'dark' || raw.theme === 'light') progress.theme = raw.theme;
  if (typeof raw.studentCode === 'string') progress.studentCode = sanitizeStudentCode(raw.studentCode);
  const validCaseIds = Array.isArray(cases) ? new Set(cases.map((item) => item.id)) : null;
  if (typeof raw.activeCaseId === 'string' && (!validCaseIds || validCaseIds.has(raw.activeCaseId))) {
    progress.activeCaseId = raw.activeCaseId;
  }
  const bySegment = new Map();
  if (Array.isArray(raw.annotations)) {
    for (const item of raw.annotations) {
      const normalized = normalizeAnnotationRecord(item, cases);
      if (!normalized) continue;
      bySegment.set(`${normalized.caseId}/${normalized.segmentId}`, normalized);
    }
  }
  progress.annotations = Array.from(bySegment.values());
  if (raw.completedCases && typeof raw.completedCases === 'object') {
    for (const [caseId, timestamp] of Object.entries(raw.completedCases)) {
      if ((!validCaseIds || validCaseIds.has(caseId)) && validTimestamp(timestamp)) {
        progress.completedCases[caseId] = new Date(timestamp).toISOString();
      }
    }
  }
  const seenCompleted = new Set();
  if (Array.isArray(raw.completionOrder)) {
    for (const caseId of raw.completionOrder) {
      if (typeof caseId === 'string' && progress.completedCases[caseId] && !seenCompleted.has(caseId)) {
        seenCompleted.add(caseId);
        progress.completionOrder.push(caseId);
      }
    }
  }
  const remainingCompleted = Object.keys(progress.completedCases)
    .filter((caseId) => !seenCompleted.has(caseId))
    .sort((a, b) => Date.parse(progress.completedCases[a]) - Date.parse(progress.completedCases[b]));
  for (const caseId of remainingCompleted) {
    seenCompleted.add(caseId);
    progress.completionOrder.push(caseId);
  }
  const demoRuns = Number(raw.demoRuns);
  progress.demoRuns = Number.isFinite(demoRuns) ? Math.max(0, Math.min(100000, Math.floor(demoRuns))) : 0;
  return progress;
}

export function serializeProgressRecord(progress) {
  return JSON.stringify(progress, null, 2);
}

export function parseProgressRecord(text, cases = null) {
  try {
    return normalizeProgressRecord(JSON.parse(text), cases);
  } catch (_) {
    return createEmptyProgress();
  }
}

export function saveProgressToStorage(storage, progress, key = REDPEN_STORAGE_KEY) {
  const normalized = normalizeProgressRecord(progress);
  storage.setItem(key, serializeProgressRecord(normalized));
  return normalized;
}

export function loadProgressFromStorage(storage, cases = null, key = REDPEN_STORAGE_KEY) {
  try {
    const text = storage.getItem(key);
    if (!text) return createEmptyProgress();
    return parseProgressRecord(text, cases);
  } catch (_) {
    return createEmptyProgress();
  }
}

export function createMemoryStorage(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
    clear() {
      data.clear();
    },
    dump() {
      return Object.fromEntries(data.entries());
    }
  };
}
