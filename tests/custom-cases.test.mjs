import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { REDPEN_CASES, caseSwitcherLabel, seededFaultSummary } from '../src/cases.js';
import { evaluateCaseAttempt, evaluatePortfolio } from '../src/scoring.js';
import { checkKeyConcepts } from '../src/correction.js';
import { buildCsvReport, buildJsonReport, buildMarkdownReport } from '../src/exporters.js';
import { createMemoryStorage, loadProgressFromStorage, saveProgressToStorage, normalizeProgressRecord } from '../src/storage.js';
import {
  CASE_HASH_PREFIX, CUSTOM_CASES_KEY, CUSTOM_CASE_LIMITS, EXAMPLE_CUSTOM_CASE, addCustomEntry, caseFileName, contentDigest,
  createCustomEntry, customCaseId, decodeCaseHash, encodeCaseHash, isCustomCaseId, loadCustomEntries, parseCaseFile,
  removeCaseFromProgress, removeCustomEntry, serializeCaseFile, toPracticeCase, validateCustomCase
} from '../src/custom-cases.js';

const source = (name) => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
const clone = (value) => JSON.parse(JSON.stringify(value));
const example = (change = () => {}) => {
  const draft = clone(EXAMPLE_CUSTOM_CASE);
  change(draft);
  return draft;
};
const valid = (change) => {
  const result = validateCustomCase(example(change));
  assert.deepEqual(result.errors, []);
  return result.value;
};
const rejectedPaths = (change) => {
  const result = validateCustomCase(example(change));
  assert.equal(result.ok, false);
  assert.equal(result.value, null);
  return result.errors.map((error) => error.path);
};
const cleanCase = () => valid((draft) => draft.steps.forEach((step) => { step.fault = null; }));
const mark = (caseData, index, type, confidence = 90) => ({
  id: `m-${index}`, caseId: caseData.id, segmentId: caseData.segments[index].id, type, correction: 'A repair with enough words.', confidence, at: '2026-01-01T00:00:00.000Z', source: 'student'
});
// Builds a link whose digest matches its payload, so only the content rules can refuse it.
const signedHash = (compact) => {
  const text = typeof compact === 'string' ? compact : JSON.stringify(compact);
  return `${CASE_HASH_PREFIX}1.${contentDigest(text)}.${Buffer.from(text, 'utf8').toString('base64url')}`;
};

test('the example case is valid and survives validation unchanged', () => {
  assert.deepEqual(clone(valid()), clone(EXAMPLE_CUSTOM_CASE));
});

test('custom case validation reports every missing field with its path', () => {
  assert.deepEqual(rejectedPaths((draft) => {
    draft.title = '  ';
    draft.subject = '';
    draft.prompt = '\n';
    draft.steps[0].text = '';
    draft.steps[2].fault.repair = ' ';
    draft.steps[2].fault.type = '';
  }), ['title', 'subject', 'prompt', 'steps.0.text', 'steps.2.fault.type', 'steps.2.fault.repair']);
});

test('custom case validation accepts 3 to 10 steps and nothing outside that range', () => {
  const withSteps = (count) => example((draft) => {
    draft.steps = Array.from({ length: count }, (_, index) => ({ text: `Line ${index}`, fault: null }));
  });
  for (const count of [3, 10]) assert.equal(validateCustomCase(withSteps(count)).ok, true, `${count} steps`);
  for (const count of [0, 2, 11]) assert.equal(validateCustomCase(withSteps(count)).ok, false, `${count} steps`);
});

test('custom case validation rejects unknown fields, wrong types, and a wrong schema', () => {
  assert.deepEqual(rejectedPaths((draft) => { draft.script = 'x'; }), ['']);
  assert.deepEqual(rejectedPaths((draft) => { draft.steps[0].hint = 'faulty'; }), ['steps.0']);
  assert.deepEqual(rejectedPaths((draft) => { draft.steps[2].fault.score = 5; }), ['steps.2.fault']);
  assert.deepEqual(rejectedPaths((draft) => { draft.schema = 'redpen-case/v9'; }), ['schema']);
  assert.deepEqual(rejectedPaths((draft) => { draft.title = 7; }), ['title']);
  assert.deepEqual(rejectedPaths((draft) => { draft.steps[2].fault.terms = 'add 12'; }), ['steps.2.fault.terms']);
  assert.deepEqual(rejectedPaths((draft) => { draft.steps[1] = null; }), ['steps.1']);
  for (const junk of [null, undefined, 4, 'text', []]) assert.equal(validateCustomCase(junk).ok, false);
  assert.equal(validateCustomCase(JSON.parse(`{"__proto__":{"x":1},${JSON.stringify(EXAMPLE_CUSTOM_CASE).slice(1)}`)).ok, false);
});

test('custom case validation enforces every length limit', () => {
  const long = (limit) => 'a'.repeat(limit + 1);
  assert.deepEqual(rejectedPaths((draft) => {
    draft.title = long(CUSTOM_CASE_LIMITS.title);
    draft.subject = long(CUSTOM_CASE_LIMITS.subject);
    draft.prompt = long(CUSTOM_CASE_LIMITS.prompt);
    draft.steps[0].text = long(CUSTOM_CASE_LIMITS.stepText);
    draft.steps[2].fault.repair = long(CUSTOM_CASE_LIMITS.repair);
    draft.steps[2].fault.terms = [long(CUSTOM_CASE_LIMITS.term)];
    draft.steps[3].fault.terms = Array.from({ length: CUSTOM_CASE_LIMITS.terms + 1 }, (_, index) => `term ${index}`);
  }), ['title', 'subject', 'prompt', 'steps.0.text', 'steps.2.fault.repair', 'steps.2.fault.terms', 'steps.3.fault.terms']);
});

test('a second error type must be known and differ from the first', () => {
  assert.deepEqual(rejectedPaths((draft) => { draft.steps[3].fault.acceptedType = 'logical-leap'; }), ['steps.3.fault.acceptedType']);
  assert.deepEqual(rejectedPaths((draft) => { draft.steps[3].fault.acceptedType = 'typo'; }), ['steps.3.fault.acceptedType']);
  const practice = toPracticeCase(valid());
  const secondary = evaluateCaseAttempt(practice, [mark(practice, 3, 'conceptual-confusion')]);
  assert.equal(secondary.typeAccuracy, 100);
});

test('a case where every step is wrong is refused, because marking everything would be perfect', () => {
  const fault = { type: 'sign-algebra', acceptedType: null, repair: 'Fix it.', terms: [] };
  assert.deepEqual(rejectedPaths((draft) => draft.steps.forEach((step) => { step.fault = fault; })), ['steps']);
});

test('invisible control and direction characters are removed from authored text', () => {
  const value = valid((draft) => {
    draft.title = ' Two\u202e  lines\u0000\n here ';
    draft.steps[0].text = 'First\r\nSecond\u200b';
  });
  assert.equal(value.title, 'Two lines here');
  assert.equal(value.steps[0].text, 'First\nSecond');
});

test('a zero-fault custom case is valid, scores 100 for restraint, and drops with each false alarm', () => {
  const practice = toPracticeCase(cleanCase());
  const restrained = evaluateCaseAttempt(practice, []);
  assert.equal(restrained.faultCount, 0);
  assert.equal(restrained.overall, 100);
  assert.equal(restrained.recall, null);
  const one = evaluateCaseAttempt(practice, [mark(practice, 0, 'sign-algebra')]).overall;
  const two = evaluateCaseAttempt(practice, [mark(practice, 0, 'sign-algebra'), mark(practice, 1, 'sign-algebra')]).overall;
  assert.ok(restrained.overall > one && one > two, `${one} ${two}`);
  assert.equal(evaluatePortfolio([...REDPEN_CASES, practice], [], { [practice.id]: '2026-01-01T00:00:00.000Z' }).overall, 100);
});

test('a custom case runs through the same scoring engine as the built-in library', () => {
  const practice = toPracticeCase(valid());
  const perfect = evaluateCaseAttempt(practice, [mark(practice, 2, 'sign-algebra', 100), mark(practice, 3, 'logical-leap', 100)]);
  assert.equal(perfect.overall, 100);
  const everything = evaluateCaseAttempt(practice, practice.segments.map((_, index) => mark(practice, index, 'sign-algebra', 100)));
  assert.ok(everything.overall < perfect.overall);
  assert.equal(checkKeyConcepts('Add 12 so x = 17', practice.segments[2].fault).matchedCount, 2);
});

test('nothing shown before the reveal tells a faulty custom case from a clean one', () => {
  const faulty = toPracticeCase(valid());
  const clean = toPracticeCase(cleanCase());
  const visible = (caseData) => ({
    label: caseSwitcherLabel(caseData, 10, 11),
    summary: seededFaultSummary(caseData, false),
    card: [caseData.subject, caseData.difficulty, caseData.estimatedMinutes, caseData.sourcePacket, caseData.learningGoal],
    steps: caseData.segments.map(({ label, kind, text }) => [label, kind, text])
  });
  assert.deepEqual(visible(faulty), visible(clean));
  assert.equal(visible(faulty).summary.total, null);
});

test('a custom case id follows its content, so a changed answer key gets a new id', () => {
  const id = customCaseId(valid());
  assert.ok(isCustomCaseId(id) && /^custom-[0-9a-f]{28}$/.test(id));
  assert.equal(customCaseId(valid()), id);
  assert.notEqual(customCaseId(valid((draft) => { draft.steps[2].fault = null; })), id);
  assert.ok(REDPEN_CASES.every((item) => !isCustomCaseId(item.id)));
});

test('a case file round-trips and a damaged file is refused with a reason', () => {
  const value = valid();
  assert.deepEqual(parseCaseFile(serializeCaseFile(value)).value, value);
  for (const text of ['', '{', '[]', 'null', '{"schema":"redpen-case/v1"}', 'x'.repeat(CUSTOM_CASE_LIMITS.fileBytes + 1), undefined]) {
    const result = parseCaseFile(text);
    assert.equal(result.ok, false);
    assert.ok(result.errors[0].message.length > 0);
  }
});

test('case file names hold only safe characters', () => {
  assert.equal(caseFileName({ title: '../../=Étude <b>' }), 'redpen-case-e-tude-b.json');
  assert.equal(caseFileName({ title: '方程式' }), 'redpen-case-custom.json');
});

test('a #case= link round-trips every field, including symbols outside ASCII', () => {
  const value = valid((draft) => {
    draft.title = 'Ångström √2 方程式 🧪';
    draft.steps[1].text = 'x² ≤ 5\n<b>not markup</b>';
  });
  const hash = encodeCaseHash(value);
  assert.match(hash, /^#case=1\.[0-9a-f]{28}\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeCaseHash(hash).value, value);
  assert.deepEqual(decodeCaseHash(encodeCaseHash(cleanCase())).value, cleanCase());
});

test('damaged, truncated, and foreign hashes are refused without throwing', () => {
  const hash = encodeCaseHash(valid());
  const flipped = hash.slice(0, -5) + (hash.at(-5) === 'A' ? 'B' : 'A') + hash.slice(-4);
  for (const bad of ['', '#cases-heading', '#case=', '#case=1.', hash.slice(0, -7), flipped, `${hash}!`, `${hash}%20`,
    hash.replace('#case=1.', '#case=2.'), '#case=<script>', null, undefined, 42]) {
    const result = decodeCaseHash(bad);
    assert.equal(result.ok, false, String(bad).slice(0, 40));
    assert.equal(result.value, null);
  }
});

test('a link with a matching digest still has to pass the case rules', () => {
  const steps = [['One'], ['Two'], ['Three']];
  assert.equal(decodeCaseHash(signedHash(['T', 'S', 'P', steps])).ok, true);
  for (const compact of ['not json', {}, ['T', 'S', 'P'], ['T', 'S', 'P', steps, 1], ['', 'S', 'P', steps], ['T', 'S', 'P', steps.slice(1)],
    ['T', 'S', 'P', [['One', 99, -1, 'Fix', []], ...steps]], ['T', 'S', 'P', [['One', 'length', -1, 'Fix', []], ...steps]],
    ['T', 'S', 'P', [['One', 0, 0, 'Fix', []], ...steps]], ['T', 'S', 'P', [['One', 0], ...steps]]]) {
    assert.equal(decodeCaseHash(signedHash(compact)).ok, false, JSON.stringify(compact));
  }
});

test('a case too long for a link has no link, and an overlong hash is refused before decoding', () => {
  const huge = valid((draft) => {
    draft.steps = Array.from({ length: 10 }, (_, index) => ({ text: `${index}${'x'.repeat(590)}`, fault: null }));
    draft.steps[0].fault = { type: 'sign-algebra', acceptedType: null, repair: 'y'.repeat(800), terms: [] };
  });
  assert.equal(encodeCaseHash(huge), null);
  assert.deepEqual(parseCaseFile(serializeCaseFile(huge)).value, huge);
  assert.match(decodeCaseHash(`${CASE_HASH_PREFIX}1.${'0'.repeat(28)}.${'A'.repeat(CUSTOM_CASE_LIMITS.hashChars)}`).errors[0].message, /too long/);
});

test('the saved library keeps one copy per case, drops damaged entries, and stops at its limit', () => {
  const storage = createMemoryStorage();
  assert.deepEqual(loadCustomEntries(storage), []);
  assert.equal(addCustomEntry(storage, createCustomEntry(valid(), 'shared')), true);
  assert.equal(addCustomEntry(storage, createCustomEntry(valid(), 'authored')), true);
  assert.deepEqual(loadCustomEntries(storage).map((entry) => entry.origin), ['authored']);
  const record = JSON.parse(storage.getItem(CUSTOM_CASES_KEY));
  record.cases.unshift({ origin: 'shared', case: { title: 'broken' } }, null);
  storage.setItem(CUSTOM_CASES_KEY, JSON.stringify(record));
  assert.equal(loadCustomEntries(storage).length, 1);
  for (let index = 1; index < CUSTOM_CASE_LIMITS.savedCases; index += 1) {
    assert.equal(addCustomEntry(storage, createCustomEntry(valid((draft) => { draft.title = `Case ${index}`; }), 'shared')), true);
  }
  assert.equal(addCustomEntry(storage, createCustomEntry(cleanCase(), 'shared')), false);
  assert.equal(loadCustomEntries(storage).length, CUSTOM_CASE_LIMITS.savedCases);
  storage.setItem(CUSTOM_CASES_KEY, 'not json');
  assert.deepEqual(loadCustomEntries(storage), []);
});

test('two tabs saving different cases keep both', () => {
  const storage = createMemoryStorage();
  const first = createCustomEntry(valid(), 'authored');
  const second = createCustomEntry(cleanCase(), 'authored');
  addCustomEntry(storage, first);
  addCustomEntry(storage, second);
  assert.deepEqual(loadCustomEntries(storage).map((entry) => entry.id), [first.id, second.id]);
  removeCustomEntry(storage, first.id);
  assert.deepEqual(loadCustomEntries(storage).map((entry) => entry.id), [second.id]);
});

test('marks on a custom case survive a reload while the case exists and are dropped after it is deleted', () => {
  const practice = toPracticeCase(valid());
  const storage = createMemoryStorage();
  const progress = normalizeProgressRecord({
    activeCaseId: practice.id,
    annotations: [mark(practice, 2, 'sign-algebra'), { ...mark(REDPEN_CASES[0], 2, 'sign-algebra'), id: 'kept' }],
    completedCases: { [practice.id]: '2026-01-01T00:00:00.000Z' }
  });
  saveProgressToStorage(storage, progress);
  assert.deepEqual(loadProgressFromStorage(storage, [...REDPEN_CASES, practice]), progress);
  const pruned = removeCaseFromProgress(progress, practice.id, REDPEN_CASES[0].id);
  assert.equal(pruned.activeCaseId, REDPEN_CASES[0].id);
  assert.deepEqual(pruned.annotations.map((item) => item.id), ['kept']);
  assert.deepEqual(pruned.completedCases, {});
  assert.deepEqual(pruned.completionOrder, []);
  assert.equal(loadProgressFromStorage(storage, REDPEN_CASES).annotations.length, 1);
});

test('student reports neutralize formulas and markup that arrive in a custom case', () => {
  const practice = toPracticeCase(valid((draft) => {
    draft.title = '=HYPERLINK("x") | <img src=x>';
    draft.subject = '＋cmd';
    draft.steps[3].fault.repair = '@SUM(A1)';
  }));
  const done = { [practice.id]: '2026-01-01T00:00:00.000Z' };
  const annotations = [mark(practice, 2, 'sign-algebra')];
  const csv = buildCsvReport([practice], annotations, done);
  assert.ok(csv.includes('"\'=HYPERLINK(""x"") | <img src=x>",\'＋cmd'));
  assert.ok(csv.includes("'@SUM(A1)"));
  assert.ok(!/(?:^|,)"?[=@＋]/m.test(csv));
  const markdown = buildMarkdownReport([practice], { annotations, completedCases: done });
  assert.ok(markdown.includes('\\| \\<img src=x\\>'));
  assert.ok(!/(?<!\\)<img/.test(markdown));
});

test('a student report on an unfinished custom case does not carry its answer key', () => {
  const practice = toPracticeCase(valid());
  const report = buildJsonReport([practice], { annotations: [mark(practice, 0, 'sign-algebra')], completedCases: {} });
  assert.ok(!report.includes(practice.segments[2].fault.correction));
  assert.equal(JSON.parse(report).summary.totalSeededFaults, 0);
});

test('the teacher panels and the case renderer never write markup from strings', () => {
  for (const name of ['author-panel.js', 'class-panel.js', 'panel-dom.js', 'custom-cases.js', 'class-insight.js']) {
    assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write|\beval\(/.test(source(name)), name);
  }
  const app = source('app.js');
  assert.ok(!/(?:note|missed)\.innerHTML/.test(app));
  assert.ok(!/innerHTML[^\n]*(?:caseData|segment\.|annotation\.)/.test(app));
});

test('app.js loads custom cases before progress and never exposes a file path as a student link', () => {
  const app = source('app.js');
  const start = app.slice(app.indexOf('function initialize()'));
  assert.ok(start.indexOf('refreshCustomCases();') < start.indexOf('state.progress = safeLoadProgress();'));
  assert.ok(/function shareBase\(\) \{\s*return \/\^https\?:\$\//.test(app));
});

test('no two modules share a top-level name, because the file fallback puts them in one scope', () => {
  const owners = new Map();
  const folder = new URL('../src/', import.meta.url);
  for (const name of readdirSync(folder).filter((file) => !['boot.js', 'file-fallback.js'].includes(file))) {
    for (const [, declared] of source(name).matchAll(/^(?:export )?(?:async )?(?:function|const|let|class) (\w+)/gm)) {
      assert.ok(!owners.has(declared), `${declared} is declared in ${owners.get(declared)} and ${name}`);
      owners.set(declared, name);
    }
  }
  assert.ok(owners.size > 100);
});
