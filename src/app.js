import { REDPEN_CASES, seededFaultSummary, caseSwitcherLabel } from './cases.js';
import { ERROR_TYPES, errorTypeById } from './taxonomy.js';
import { evaluateCaseAttempt, evaluatePortfolio, nextPracticeRecommendation, annotationOutcome, caughtFaultLabel, clampConfidence, latestLockedAnnotation, latestAnnotationsBySegment, blindSpotCaughtLabel, unfinishedCatchLabel, unfinishedMarksLabel, countLabel, computeMasteryTrajectory, formatDeltaPoints, calibrationFeedback } from './scoring.js';
import { rubricTermsLabel } from './correction.js';
import { radarPolygonPoints, radarRingPoints, radarAxisLines, radarPoint, blindSpotSummary } from './radar.js';
import { loadProgressFromStorage, saveProgressToStorage, sanitizeStudentCode, REDPEN_STORAGE_KEY } from './storage.js';
import { buildCsvReport, buildJsonReport, buildMarkdownReport, exportFileNames } from './exporters.js';
import { JUDGE_DEMO_SCRIPT, createDemoAnnotation } from './demo.js';
import { CASE_HASH_PREFIX, CUSTOM_CASES_KEY, addCustomEntry, createCustomEntry, decodeCaseHash, loadCustomEntries, removeCaseFromProgress, removeCustomEntry, toPracticeCase } from './custom-cases.js';
import { keepMathTogether } from './panel-dom.js';
import { createAuthorPanel } from './author-panel.js';
import { createClassPanel } from './class-panel.js';

// The built-in library plus every custom case saved in this browser. refreshCustomCases rebuilds it.
let CASES = REDPEN_CASES;
let customEntries = [];
// Custom cases this browser could not store. They work until the tab closes.
let sessionEntries = [];
let authorPanel = null;
const STORE_KEY = REDPEN_STORAGE_KEY;
const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const state = {
  progress: null,
  activeCaseId: CASES[0].id,
  selectedSegmentId: null,
  selectedType: null,
  confidenceTouched: false,
  finishPromptCaseId: null,
  caseRevealed: {},
  viewMode: 'student',
  demo: {
    active: false,
    annotations: [],
    index: 0,
    timer: null,
    note: '',
    complete: false,
    completedAt: null,
    revealedCases: {}
  }
};

const dom = {};

// Pen marks are decoration beside text that already states the same thing, so they are hidden from
// assistive technology. A step gets one only after it is challenged or graded.
const INK_RING = '<svg class="ink ink-ring" viewBox="0 0 80 40" aria-hidden="true" focusable="false"><path pathLength="1" d="M51 5C32 1 5 5 4 20c-1 13 20 17 40 16 19-1 33-7 32-18C75 7 52 2 29 7"/></svg>';
const INK_TICK = '<svg class="ink ink-tick" viewBox="0 0 46 40" aria-hidden="true" focusable="false"><path pathLength="1" d="M4 23c4 3 7 7 10 13C20 22 29 11 42 4"/></svg>';

function byId(id) {
  return document.getElementById(id);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[character]));
}

function storageAvailable() {
  try {
    const key = '__redpen_probe__';
    window.localStorage.setItem(key, '1');
    window.localStorage.removeItem(key);
    return true;
  } catch (_) {
    return false;
  }
}

function findCase(caseId) {
  return CASES.find((item) => item.id === caseId) || null;
}

// Must run before progress is loaded, because marks for a case that is not in CASES are dropped.
function refreshCustomCases() {
  const stored = storageAvailable() ? loadCustomEntries(window.localStorage) : [];
  sessionEntries = sessionEntries.filter((entry) => !stored.some((item) => item.id === entry.id));
  customEntries = [...stored, ...sessionEntries];
  CASES = Object.freeze([...REDPEN_CASES, ...customEntries.map((entry) => toPracticeCase(entry.value))]);
}

// A full or blocked store never costs a student the case. It falls back to this tab only.
function saveCustomCase(value, origin) {
  const entry = createCustomEntry(value, origin);
  let saved = false;
  try {
    saved = storageAvailable() && addCustomEntry(window.localStorage, entry);
  } catch (_) {
    saved = false;
  }
  if (!saved && !sessionEntries.some((item) => item.id === entry.id)) sessionEntries.push(entry);
  refreshCustomCases();
  renderCaseLibrary();
  return { id: entry.id, saved };
}

function deleteCustomCase(caseId) {
  sessionEntries = sessionEntries.filter((entry) => entry.id !== caseId);
  if (storageAvailable()) removeCustomEntry(window.localStorage, caseId);
  refreshCustomCases();
  const wasActive = state.activeCaseId === caseId;
  state.progress = removeCaseFromProgress(state.progress, caseId, CASES[0].id);
  delete state.caseRevealed[caseId];
  persistProgress();
  if (wasActive) {
    state.activeCaseId = CASES[0].id;
    clearStepSelection();
  }
  fillMobileCaseSwitcher();
  renderAll();
}

function clearStepSelection() {
  state.selectedSegmentId = null;
  state.selectedType = null;
  state.confidenceTouched = false;
  state.finishPromptCaseId = null;
}

function renderCaseLibrary() {
  renderCaseList();
  fillMobileCaseSwitcher();
  renderDashboard();
}

// Opens the case carried by a #case= link. The hash is removed once the case is stored, so a reload
// does not repeat the import. It stays when only this tab holds the case, so a reload still works.
function openSharedCase() {
  if (!window.location.hash.startsWith(CASE_HASH_PREFIX)) return;
  const result = decodeCaseHash(window.location.hash);
  dom.linkProblem.hidden = result.ok;
  dom.linkProblem.textContent = result.ok ? '' : result.errors[0].message;
  let clearHash = true;
  if (result.ok) {
    const { id, saved } = saveCustomCase(result.value, 'shared');
    clearHash = saved;
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    selectCase(id);
    announce(`${result.value.title} opened from a link.`);
  }
  if (!clearHash) return;
  try {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  } catch (_) {
    // Some browsers refuse this on file pages. The leftover hash only repeats a harmless import.
  }
}

// A link to a file on this computer would show its folder path and open nowhere else.
function shareBase() {
  return /^https?:$/.test(window.location.protocol) ? window.location.origin + window.location.pathname : null;
}

function safeLoadProgress() {
  if (!storageAvailable()) return loadProgressFromStorage(failingMemoryStorage(), CASES, STORE_KEY);
  return loadProgressFromStorage(window.localStorage, CASES, STORE_KEY);
}

function failingMemoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) || null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key)
  };
}

function updateStorageState() {
  if (!storageAvailable()) {
    dom.storageState.textContent = 'Local storage is unavailable in this browser context. This session still works, but evidence will not persist.';
    return;
  }
  dom.storageState.textContent = `${countLabel(state.progress.annotations.length, 'local annotation', 'local annotations')} stored in this browser. No evidence is transmitted.`;
}

function persistProgress() {
  if (!storageAvailable()) {
    updateStorageState();
    return;
  }
  state.progress.updatedAt = new Date().toISOString();
  state.progress = saveProgressToStorage(window.localStorage, state.progress, STORE_KEY);
  updateStorageState();
}

function activeAnnotations() {
  return state.viewMode === 'demo' ? state.demo.annotations : state.progress.annotations;
}

// A revealed case counts as finished evidence in either view: the stored completions of the
// student, or the cases the Show me tour has revealed.
function activeCompletedCases() {
  return state.viewMode === 'student' ? state.progress.completedCases : state.demo.revealedCases;
}

function activeCompletionOrder() {
  if (state.viewMode === 'student') return state.progress.completionOrder || [];
  return Object.keys(state.demo.revealedCases).filter((caseId) => state.demo.revealedCases[caseId]);
}

function activeCase() {
  return findCase(state.activeCaseId) || CASES[0];
}

function caseIsRevealed(caseId) {
  if (state.viewMode === 'demo') return Boolean(state.demo.revealedCases[caseId]);
  return Boolean(state.caseRevealed[caseId] || state.progress.completedCases[caseId]);
}

function annotationForSegment(caseId, segmentId) {
  const list = activeAnnotations();
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (list[index].caseId === caseId && list[index].segmentId === segmentId) return list[index];
  }
  return null;
}

function setText(element, value) {
  element.textContent = value;
}

// A rate is null while there is nothing to measure it on, or while its answer key is hidden.
function rateLabel(value) {
  return value === null ? 'Not measured' : `${value}%`;
}

function clearChildren(element) {
  while (element.firstChild) element.removeChild(element.firstChild);
}

function makeButton(className, text, onClick, attributes = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = text;
  for (const [key, value] of Object.entries(attributes)) button.setAttribute(key, value);
  button.addEventListener('click', onClick);
  return button;
}

function initialize() {
  for (const id of [
    'theme-toggle', 'demo-button', 'export-menu', 'export-json', 'export-csv', 'export-markdown', 'reset-progress',
    'student-code', 'print-worksheet', 'link-problem',
    'case-list', 'case-list-cue', 'storage-state', 'case-title', 'back-to-step', 'case-prompt', 'case-code', 'source-packet', 'fault-distribution',
    'mobile-case-select',
    'segments', 'finish-case', 'finish-confirm', 'finish-confirm-accept', 'finish-confirm-cancel',
    'grader-content', 'feedback-panel', 'demo-banner', 'demo-note', 'catch-first-error', 'return-student',
    'score-overall', 'score-precision', 'score-recall', 'score-type', 'score-terms', 'score-calibration',
    'score-false-alarm', 'radar-chart', 'radar-summary', 'type-table-body', 'type-table-note', 'trajectory-content', 'case-results', 'recommendation',
    'evidence-mode', 'live-region', 'sw-state', 'calibration-heading', 'calibration-feedback',
    'shortcuts-dialog'
  ]) {
    dom[id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = byId(id);
  }
  refreshCustomCases();
  state.progress = safeLoadProgress();
  state.activeCaseId = state.progress.activeCaseId || CASES[0].id;
  restoreLockedSelection();
  applyTheme(state.progress.theme || preferredTheme(), Boolean(state.progress.theme));
  watchSystemTheme();
  syncExportMenu();
  bindStaticControls();
  buildMobileCaseSwitcher();
  bindPrintHandlers();
  bindStorageSync();
  authorPanel = createAuthorPanel(byId('author-dialog'), byId('open-author'), {
    entries: () => customEntries,
    save: saveCustomCase,
    remove: deleteCustomCase,
    open: selectCase,
    download: downloadText,
    shareBase
  });
  createClassPanel(byId('class-dialog'), byId('open-class'), { cases: () => CASES, download: downloadText });
  renderAll();
  openSharedCase();
  window.addEventListener('hashchange', openSharedCase);
  registerServiceWorker();
}

// Source packets always print, even when the student collapsed the details element on screen.
// The beforeprint handler forces every source details open and the afterprint handler restores
// the exact prior state, so printing never changes what the student sees afterward.
function bindPrintHandlers() {
  let forcedOpen = [];
  window.addEventListener('beforeprint', () => {
    if (!document.body.dataset.printDesk) {
      const classDialog = byId('class-dialog');
      document.body.dataset.printDesk = classDialog && classDialog.open ? 'class' : 'student';
    }
    forcedOpen = [];
    for (const details of document.querySelectorAll('details.source-details')) {
      if (!details.open) {
        forcedOpen.push(details);
        details.open = true;
      }
    }
  });
  window.addEventListener('afterprint', () => {
    for (const details of forcedOpen) details.open = false;
    forcedOpen = [];
    delete document.body.dataset.printDesk;
  });
}

// When another tab writes progress, reload it cleanly so two tabs never overwrite each other.
function bindStorageSync() {
  window.addEventListener('storage', (event) => {
    // The key is null when another tab clears the whole store.
    if (event.key === CUSTOM_CASES_KEY || event.key === null) {
      refreshCustomCases();
      if (authorPanel) authorPanel.refresh();
      // Only the lists change, so a half-written mark on the open case survives.
      if (event.key !== null && findCase(state.activeCaseId)) {
        renderCaseLibrary();
        return;
      }
    }
    if (![STORE_KEY, CUSTOM_CASES_KEY, null].includes(event.key)) return;
    state.progress = safeLoadProgress();
    // The tour keeps its own evidence on screen. The student record is current when it ends.
    if (state.viewMode === 'demo') return;
    if (!findCase(state.progress.activeCaseId)) state.progress.activeCaseId = CASES[0].id;
    state.activeCaseId = state.progress.activeCaseId;
    state.selectedSegmentId = null;
    state.selectedType = null;
    state.confidenceTouched = false;
    state.finishPromptCaseId = null;
    applyTheme(state.progress.theme || preferredTheme(), Boolean(state.progress.theme));
    if (dom.studentCode) dom.studentCode.value = state.progress.studentCode || '';
    fillMobileCaseSwitcher();
    renderAll();
    announce('Local evidence refreshed from another tab.');
  });
}

function restoreLockedSelection() {
  const latest = latestLockedAnnotation(activeCase(), state.progress.annotations);
  if (!latest) return;
  state.selectedSegmentId = latest.segmentId;
  state.selectedType = latest.type;
}

function preferredTheme() {
  if (typeof window.matchMedia !== 'function') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// The manual flag records whether the student picked the theme explicitly. Only a manual choice
// is persisted, so a student who never touched the toggle keeps following the OS theme live.
function applyTheme(theme, manual = false) {
  const value = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = value;
  if (manual) state.progress.theme = value;
  const target = value === 'dark' ? 'Light theme' : 'Dark theme';
  dom.themeToggle.textContent = target;
  dom.themeToggle.setAttribute('aria-label', `Switch to ${target.toLowerCase()}`);
}

// When the student has not chosen a theme, an OS light/dark switch updates the page live. The
// guard covers engines where matchMedia or MediaQueryList.addEventListener is absent.
function watchSystemTheme() {
  if (typeof window.matchMedia !== 'function') return;
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = (event) => {
    if (state.progress.theme) return;
    applyTheme(event.matches ? 'dark' : 'light');
  };
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', onChange);
  } else if (typeof query.addListener === 'function') {
    query.addListener(onChange);
  }
}

// The export menu stays open on desktop so the three buttons read inline, and collapses into a
// native dropdown at 640px and below. The HTML ships with open set so desktop never flashes a
// closed menu before this script runs; on phones this removes it on first load.
function syncExportMenu() {
  if (!dom.exportMenu || typeof window.matchMedia !== 'function') return;
  const wide = window.matchMedia('(min-width: 641px)');
  const sync = () => {
    if (wide.matches) dom.exportMenu.setAttribute('open', '');
    else dom.exportMenu.removeAttribute('open');
  };
  if (typeof wide.addEventListener === 'function') {
    wide.addEventListener('change', sync);
  } else if (typeof wide.addListener === 'function') {
    wide.addListener(sync);
  }
  sync();
}

function bindStaticControls() {
  dom.themeToggle.addEventListener('click', () => {
    const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    applyTheme(current === 'dark' ? 'light' : 'dark', true);
    persistProgress();
  });
  dom.demoButton.addEventListener('click', startJudgeDemo);
  dom.catchFirstError.addEventListener('click', catchFirstError);
  dom.returnStudent.addEventListener('click', returnToStudentEvidence);
  dom.exportJson.addEventListener('click', () => downloadReport('json'));
  dom.exportCsv.addEventListener('click', () => downloadReport('csv'));
  dom.exportMarkdown.addEventListener('click', () => downloadReport('markdown'));
  // Escape closes the export dropdown and returns focus to its summary. Choosing a format also
  // closes the menu on small screens where it floats as a dropdown.
  if (dom.exportMenu) {
    dom.exportMenu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      dom.exportMenu.removeAttribute('open');
      const summary = dom.exportMenu.querySelector('summary');
      if (summary) summary.focus();
    });
    for (const button of [dom.exportJson, dom.exportCsv, dom.exportMarkdown]) {
      button.addEventListener('click', () => {
        if (typeof window.matchMedia === 'function' && !window.matchMedia('(min-width: 641px)').matches) {
          dom.exportMenu.removeAttribute('open');
        }
      });
    }
  }
  dom.resetProgress.addEventListener('click', resetStudentProgress);
  if (dom.studentCode) {
    dom.studentCode.value = state.progress.studentCode || '';
    dom.studentCode.addEventListener('input', () => {
      state.progress.studentCode = sanitizeStudentCode(dom.studentCode.value);
      persistProgress();
    });
  }
  if (dom.printWorksheet) {
    dom.printWorksheet.addEventListener('click', () => {
      document.body.dataset.printDesk = 'student';
      window.print();
    });
  }
  dom.finishCase.addEventListener('click', requestFinishCase);
  dom.finishConfirmCancel.addEventListener('click', () => dismissFinishPrompt(true));
  dom.finishConfirmAccept.addEventListener('click', () => {
    state.finishPromptCaseId = null;
    finishActiveCase();
  });
  dom.finishConfirm.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    dismissFinishPrompt(true);
  });
  dom.segments.addEventListener('keydown', handleSegmentKeys);
  dom.backToStep.addEventListener('click', () => focusStep(state.selectedSegmentId));
  if (dom.shortcutsDialog) {
    for (const button of dom.shortcutsDialog.querySelectorAll('[data-close-panel]')) {
      button.addEventListener('click', () => dom.shortcutsDialog.close());
    }
  }
  for (const link of document.querySelectorAll('.skip-link')) {
    link.addEventListener('click', (event) => {
      const target = document.querySelector(link.getAttribute('href'));
      if (!target) return;
      event.preventDefault();
      target.focus({ preventScroll: true });
      target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    });
  }
}

function renderAll() {
  renderCaseList();
  syncMobileCaseSwitcher();
  renderCase();
  renderGraderPanel();
  renderDashboard();
  renderDemoBanner();
}

function renderCaseList() {
  const scrollLeft = dom.caseList.scrollLeft;
  clearChildren(dom.caseList);
  const annotations = activeAnnotations();
  if (dom.caseListCue) {
    const completedCount = Object.keys(activeCompletedCases()).filter((caseId) => activeCompletedCases()[caseId]).length;
    dom.caseListCue.textContent = completedCount > 0
      ? `${CASES.length} cases · ${completedCount} done · swipe`
      : `${CASES.length} cases · swipe`;
  }
  for (const caseData of CASES) {
    const count = annotations.filter((annotation) => annotation.caseId === caseData.id).length;
    const finished = state.viewMode === 'student' && Boolean(state.progress.completedCases[caseData.id]);
    const evaluation = count || finished ? evaluateCaseAttempt(caseData, annotations) : null;
    const item = document.createElement('li');
    const button = makeButton('case-card', '', () => selectCase(caseData.id), {
      'aria-current': caseData.id === state.activeCaseId ? 'true' : 'false'
    });
    const title = document.createElement('strong');
    title.textContent = caseData.title;
    const meta = document.createElement('span');
    meta.className = 'case-card-meta';
    meta.textContent = `${caseData.subject} · ${caseData.difficulty} · ${caseData.estimatedMinutes}\u00a0min`;
    const status = document.createElement('span');
    status.className = 'case-card-status';
    if (evaluation) {
      const revealed = caseIsRevealed(caseData.id);
      const score = revealed ? `score ${evaluation.overall}%` : 'score hidden until reveal';
      status.textContent = `${caughtFaultLabel(evaluation, revealed)} · ${score}`;
    } else {
      status.textContent = 'Not graded yet';
    }
    button.append(title, meta, status);
    item.appendChild(button);
    dom.caseList.appendChild(item);
  }
  dom.caseList.scrollLeft = scrollLeft;
}

// The mobile case switcher is a native select built from standing case metadata, and refilled when
// a custom case is added or deleted. It routes
// through selectCase, so it stays in lockstep with the sidebar cards in every mode, including
// demo mode, and its options never carry a fault count or an answer key.
function buildMobileCaseSwitcher() {
  fillMobileCaseSwitcher();
  dom.mobileCaseSelect.addEventListener('change', () => {
    if (dom.mobileCaseSelect.value !== state.activeCaseId) selectCase(dom.mobileCaseSelect.value);
  });
}

function fillMobileCaseSwitcher() {
  clearChildren(dom.mobileCaseSelect);
  CASES.forEach((caseData, index) => {
    const option = document.createElement('option');
    option.value = caseData.id;
    option.textContent = caseSwitcherLabel(caseData, index, CASES.length);
    dom.mobileCaseSelect.appendChild(option);
  });
  syncMobileCaseSwitcher();
}

// Keep the select pointing at the active case no matter which control changed it, so the bar and
// the sidebar never disagree about which case is open.
function syncMobileCaseSwitcher() {
  if (dom.mobileCaseSelect.value !== state.activeCaseId) dom.mobileCaseSelect.value = state.activeCaseId;
}

function selectCase(caseId) {
  // Demo mode is strictly isolated to the scripted example case. Selecting any other case
  // leaves demo mode first so no answer key can be revealed outside the scripted tour.
  if (state.viewMode === 'demo' && caseId !== JUDGE_DEMO_SCRIPT.caseId) {
    stopDemoTimer();
    state.viewMode = 'student';
    state.demo.active = false;
    state.demo.note = '';
  }
  state.activeCaseId = caseId;
  dom.linkProblem.hidden = true;
  clearStepSelection();
  if (state.viewMode === 'student') {
    state.progress.activeCaseId = caseId;
    persistProgress();
  }
  renderAll();
  showActiveCaseCard();
  dom.caseTitle.focus({ preventScroll: true });
  dom.caseTitle.scrollIntoView({ block: 'start' });
}

// The case folder scrolls on its own, and custom cases sit at its end. Only the folder moves here.
function showActiveCaseCard() {
  const card = dom.caseList.querySelector('[aria-current="true"]');
  if (!card) return;
  const sidebar = dom.caseList.closest('.case-sidebar');
  const cardBox = card.getBoundingClientRect();
  const sidebarBox = sidebar.getBoundingClientRect();
  if (cardBox.bottom > sidebarBox.bottom) sidebar.scrollTop += cardBox.bottom - sidebarBox.bottom + 8;
  else if (cardBox.top < sidebarBox.top) sidebar.scrollTop -= sidebarBox.top - cardBox.top + 8;
}

function renderCase() {
  const caseData = activeCase();
  setText(dom.caseTitle, caseData.title);
  dom.caseTitle.setAttribute('tabindex', '-1');
  setText(dom.casePrompt, caseData.prompt);
  dom.caseCode.hidden = !caseData.code;
  setText(dom.caseCode.firstElementChild, caseData.code || '');
  renderSourcePacket(caseData);
  renderFaultDistribution(caseData);
  renderFinishPrompt(caseData);
  renderSegments(caseData);
  // Finish is disabled throughout demo mode, whether the tour is active or already complete,
  // so no practice case answer key can be revealed without locking a real student attempt.
  dom.finishCase.disabled = caseIsRevealed(caseData.id) || state.viewMode === 'demo';
}

function renderSourcePacket(caseData) {
  dom.sourcePacket.parentElement.hidden = caseData.sourcePacket.length === 0;
  clearChildren(dom.sourcePacket);
  for (const line of caseData.sourcePacket) {
    const paragraph = document.createElement('p');
    paragraph.textContent = line;
    dom.sourcePacket.appendChild(paragraph);
  }
}

function renderFaultDistribution(caseData) {
  const summary = seededFaultSummary(caseData, caseIsRevealed(caseData.id));
  clearChildren(dom.faultDistribution);
  if (!summary.revealed) {
    const hidden = document.createElement('p');
    hidden.className = 'distribution-hidden';
    hidden.textContent = 'The number and types of seeded faults stay hidden until you finish this case. An answer can have no fault at all. A step is faulty if its claim or its reasoning is wrong.';
    dom.faultDistribution.appendChild(hidden);
    return;
  }
  const { overall } = evaluateCaseAttempt(caseData, activeAnnotations());
  if (overall !== null) {
    const grade = document.createElement('span');
    grade.className = 'case-grade';
    grade.innerHTML = `<span class="visually-hidden">Case score </span>${escapeHtml(overall)}%${INK_RING}`;
    dom.faultDistribution.appendChild(grade);
  }
  const total = document.createElement('span');
  total.className = 'distribution-total';
  total.textContent = summary.total ? countLabel(summary.total, 'seeded fault', 'seeded faults') : 'No seeded faults. Every step is correct.';
  dom.faultDistribution.appendChild(total);
  for (const type of ERROR_TYPES) {
    const seeded = summary.types.find((entry) => entry.typeId === type.id);
    if (!seeded) continue;
    const chip = document.createElement('span');
    chip.className = 'distribution-chip';
    chip.style.setProperty('--type-color', type.color);
    chip.textContent = `${type.shortName} ${seeded.count}`;
    dom.faultDistribution.appendChild(chip);
  }
}

function renderFinishPrompt(caseData) {
  const open = state.finishPromptCaseId === caseData.id
    && !caseIsRevealed(caseData.id);
  if (!open) state.finishPromptCaseId = null;
  dom.finishConfirm.hidden = !open;
  if (open) {
    const marked = latestAnnotationsBySegment(activeAnnotations(), caseData.id).size;
    const title = byId('finish-confirm-title');
    const text = byId('finish-confirm-text');
    const accept = byId('finish-confirm-accept');
    if (marked === 0) {
      title.textContent = 'Finish this case with no marks?';
      text.textContent = 'Finishing now records your verdict that every step is correct. That is the perfect answer when the case has no seeded fault, and it scores zero when the case has any. The case then locks and later marks are not scored.';
      accept.textContent = 'Finish with no marks';
    } else {
      title.textContent = 'Finish and reveal this case?';
      text.textContent = 'Finishing locks the case and reveals every seeded fault. Marks already made are scored as they are, and no new marks can be added afterward.';
      accept.textContent = 'Finish and reveal';
    }
  }
}

function dismissFinishPrompt(returnFocus) {
  state.finishPromptCaseId = null;
  renderFinishPrompt(activeCase());
  if (returnFocus) dom.finishCase.focus();
}

function segmentStatus(caseData, segment) {
  const annotation = annotationForSegment(caseData.id, segment.id);
  const revealed = caseIsRevealed(caseData.id);
  if (annotation) {
    const outcome = annotationOutcome(caseData, annotation);
    if (!outcome.detectionCorrect) return 'false-alarm';
    return outcome.typeCorrect ? 'correct' : 'wrong-type';
  }
  if (revealed) return segment.fault ? 'missed' : 'clean';
  return 'unmarked';
}

function statusLabel(status) {
  return {
    correct: 'catch confirmed',
    'wrong-type': 'type needs repair',
    'false-alarm': 'false alarm',
    missed: 'missed fault',
    clean: 'clean step',
    unmarked: 'ungraded'
  }[status] || 'ungraded';
}

// Corrections and custom cases are typed by people, so they are only ever added as text.
function appendNoteText(note, heading, detail, correction) {
  [['strong', heading], ['span', detail], ['em', correction]].forEach(([tag, text]) => {
    const part = document.createElement(tag);
    part.textContent = text;
    note.appendChild(part);
  });
}

function renderSegments(caseData) {
  clearChildren(dom.segments);
  caseData.segments.forEach((segment) => {
    const card = document.createElement('div');
    card.setAttribute('role', 'listitem');
    const status = segmentStatus(caseData, segment);
    card.className = `segment-card segment-${status}${segment.id === state.selectedSegmentId ? ' selected' : ''}`;
    card.dataset.segmentId = segment.id;

    const head = document.createElement('div');
    head.className = 'segment-head';
    const label = document.createElement('span');
    label.className = 'segment-label';
    label.textContent = segment.label;
    if (segment.id === state.selectedSegmentId || annotationForSegment(caseData.id, segment.id)) {
      label.classList.add('inked');
      label.insertAdjacentHTML('beforeend', INK_RING);
    }
    const kind = document.createElement('span');
    kind.className = 'segment-kind';
    kind.textContent = segment.kind;
    const statusChip = document.createElement('span');
    statusChip.className = `status-chip status-${status}`;
    statusChip.textContent = statusLabel(status);
    head.append(label, kind, statusChip);

    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'segment-select';
    select.dataset.segmentId = segment.id;
    select.setAttribute('aria-pressed', segment.id === state.selectedSegmentId ? 'true' : 'false');
    const audibleLabel = document.createElement('span');
    audibleLabel.className = 'visually-hidden';
    audibleLabel.textContent = `${segment.label}. Select this step for grading.`;
    const text = document.createElement('span');
    text.className = 'segment-text';
    text.textContent = keepMathTogether(segment.text);
    select.append(audibleLabel, text);
    select.addEventListener('click', () => selectSegment(segment.id));

    const annotation = annotationForSegment(caseData.id, segment.id);
    card.append(head, select);
    if (annotation) {
      const note = document.createElement('div');
      note.className = 'annotation-note';
      const type = errorTypeById(annotation.type);
      const outcome = annotationOutcome(caseData, annotation);
      const verdict = outcome.detectionCorrect
        ? outcome.typeCorrect
          ? outcome.typeIsPrimary ? 'Correct location and type.' : `Correct location. Accepted type, with ${outcome.expectedTypeName} as the primary label.`
          : `Correct location. Expected ${outcome.expectedTypeName}.`
        : 'This step is clean, so the mark is a false alarm.';
      appendNoteText(note, type ? type.shortName : 'Unknown type', verdict, annotation.correction || 'No correction written');
      card.appendChild(note);
    }
    if (caseIsRevealed(caseData.id) && segment.fault && !annotation) {
      const missed = document.createElement('div');
      missed.className = 'missed-detail';
      appendNoteText(missed, `Seeded ${errorTypeById(segment.fault.type).shortName}`, segment.fault.explanation, segment.fault.correction);
      card.appendChild(missed);
    }
    dom.segments.appendChild(card);
  });
}

// Plays the pen stroke once, on the step that was just marked.
function strikeSegment(segmentId) {
  const card = dom.segments.querySelector(`[data-segment-id="${CSS.escape(segmentId)}"]`);
  if (card) card.classList.add('segment-instant-strike');
  return card;
}

function selectSegment(segmentId) {
  if (state.selectedSegmentId !== segmentId) state.confidenceTouched = false;
  state.selectedSegmentId = segmentId;
  const existing = annotationForSegment(state.activeCaseId, segmentId);
  state.selectedType = existing ? existing.type : null;
  renderSegments(activeCase());
  renderGraderPanel();
  if (window.matchMedia('(max-width: 1220px)').matches) {
    byId('grader-heading').focus({ preventScroll: true });
    byId('grader-heading').scrollIntoView({ block: 'start' });
  } else {
    focusStep(segmentId);
  }
}

function focusStep(segmentId) {
  const selected = dom.segments.querySelector(`[data-segment-id="${CSS.escape(segmentId)}"] .segment-select`);
  if (selected) selected.focus();
}

function handleSegmentKeys(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const buttons = Array.from(dom.segments.querySelectorAll('.segment-select'));
  if (!buttons.length) return;
  const current = buttons.indexOf(document.activeElement);
  if (current === -1) return;
  event.preventDefault();
  let next = current;
  if (event.key === 'ArrowDown') next = Math.min(buttons.length - 1, current + 1);
  if (event.key === 'ArrowUp') next = Math.max(0, current - 1);
  if (event.key === 'Home') next = 0;
  if (event.key === 'End') next = buttons.length - 1;
  buttons[next].focus();
}

function renderGraderPanel() {
  clearChildren(dom.graderContent);
  const caseData = activeCase();
  const segment = caseData.segments.find((item) => item.id === state.selectedSegmentId);
  dom.backToStep.hidden = !segment;
  if (segment) dom.backToStep.textContent = `Back to ${segment.label}`;
  const existingAnnotation = segment ? annotationForSegment(caseData.id, segment.id) : null;
  if (!segment) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    if (caseIsRevealed(caseData.id)) {
      empty.innerHTML = '<strong>Case complete</strong><p>Select a step to review it, or open another case.</p>';
    } else if (state.viewMode === 'demo') {
      empty.innerHTML = '<strong>Show me tour</strong><p>Catch the first error to see the red-pen loop, then continue the Show me tour.</p>';
      if (state.demo.active && state.demo.index === 0) {
        empty.appendChild(makeButton('button primary-action empty-state-action', 'Catch first error', catchFirstError));
      }
    } else {
      empty.innerHTML = `<strong>Select a step you would challenge.</strong><details><summary>Keyboard shortcuts</summary><p>Use the arrow keys to move between steps and Enter to select. Alt + 1 through ${ERROR_TYPES.length} selects an error type. Control + Enter submits your correction.</p></details>`;
      const steps = document.createElement('ol');
      steps.className = 'empty-state-steps';
      for (const label of ['Pick a step', 'Name the error', 'Write the fix']) {
        const item = document.createElement('li');
        item.textContent = label;
        steps.appendChild(item);
      }
      empty.appendChild(steps);
    }
    dom.graderContent.appendChild(empty);
    renderFeedback();
    return;
  }
  if (state.viewMode === 'demo') {
    renderDemoGrader(segment);
    renderFeedback();
    return;
  }
  if (existingAnnotation || caseIsRevealed(caseData.id)) {
    renderLockedGrader(segment, existingAnnotation);
    renderFeedback();
    return;
  }

  const form = document.createElement('form');
  form.className = 'grader-form';
  form.noValidate = true;

  const selected = document.createElement('blockquote');
  selected.className = 'selected-evidence';
  selected.textContent = keepMathTogether(segment.text);
  form.appendChild(selected);

  const typeField = document.createElement('fieldset');
  typeField.className = 'type-field';
  const legend = document.createElement('legend');
  legend.textContent = 'Error type';
  typeField.setAttribute('aria-describedby', 'type-description grader-error');
  typeField.appendChild(legend);
  ERROR_TYPES.forEach((type, index) => {
    const choice = document.createElement('label');
    choice.className = 'type-choice';
    choice.style.setProperty('--type-color', type.color);
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'error-type';
    input.value = type.id;
    input.checked = state.selectedType === type.id;
    input.addEventListener('change', () => {
      state.selectedType = type.id;
      renderTypeDescriptions(type.id);
    });
    const body = document.createElement('span');
    body.innerHTML = `<strong>${escapeHtml(type.shortName)}</strong><small>Alt + ${index + 1}</small>`;
    choice.append(input, body);
    typeField.appendChild(choice);
  });
  form.appendChild(typeField);

  const description = document.createElement('p');
  description.className = 'type-description';
  description.id = 'type-description';
  form.appendChild(description);

  const confidenceLabel = document.createElement('label');
  confidenceLabel.className = 'confidence-label';
  confidenceLabel.htmlFor = 'confidence-input';
  confidenceLabel.textContent = 'Detection confidence';
  const confidenceWrap = document.createElement('div');
  confidenceWrap.className = 'confidence-wrap';
  const confidence = document.createElement('input');
  confidence.type = 'range';
  confidence.min = '50';
  confidence.max = '100';
  confidence.step = '1';
  confidence.value = state.confidenceTouched ? String(state.confidenceValue || 75) : '75';
  confidence.id = 'confidence-input';
  confidence.setAttribute('aria-describedby', 'confidence-guidance grader-error');
  const confidenceOut = document.createElement('output');
  confidenceOut.setAttribute('for', 'confidence-input');
  confidenceOut.textContent = state.confidenceTouched ? `${confidence.value}%` : 'Choose';
  const confidenceGuidance = document.createElement('p');
  confidenceGuidance.className = 'confidence-guidance';
  confidenceGuidance.id = 'confidence-guidance';
  confidenceGuidance.textContent = state.confidenceTouched
    ? 'Confidence from 50 to 100. Below 50 would mean you think the step is probably clean.'
    : 'Move the slider or use the arrow keys to choose your confidence from 50 to 100 before submitting.';
  confidence.addEventListener('input', () => {
    state.confidenceTouched = true;
    state.confidenceValue = Number(confidence.value);
    confidenceOut.textContent = `${confidence.value}%`;
    confidenceGuidance.textContent = 'Confidence from 50 to 100. Below 50 would mean you think the step is probably clean.';
  });
  confidenceWrap.append(confidence, confidenceOut);
  form.append(confidenceLabel, confidenceWrap, confidenceGuidance);

  const correctionLabel = document.createElement('label');
  correctionLabel.htmlFor = 'correction-input';
  correctionLabel.textContent = 'Write the correction';
  const correction = document.createElement('textarea');
  correction.id = 'correction-input';
  correction.rows = 6;
  correction.maxLength = 4000;
  correction.placeholder = 'State what the step should say and why the original fails.';
  correction.setAttribute('aria-describedby', 'grader-error');
  
  correction.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.append(correctionLabel, correction);

  const errorText = document.createElement('p');
  errorText.className = 'form-error';
  errorText.id = 'grader-error';
  errorText.setAttribute('role', 'alert');
  form.appendChild(errorText);

  const actions = document.createElement('div');
  actions.className = 'form-actions';
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'button primary-action';
  submit.textContent = 'Submit annotation';
  const clearSelection = () => {
    state.selectedSegmentId = null;
    state.selectedType = null;
    state.confidenceTouched = false;
    renderAll();
    focusStep(segment.id);
  };
  const clear = makeButton('button secondary-action', 'Clear selection', clearSelection);
  actions.append(submit, clear);
  form.appendChild(actions);

  // Escape inside the grading form clears the selection exactly like the Clear selection button
  // and returns focus to the step button, so keyboard users are never trapped in the form. The
  // finish confirmation keeps its own Escape handler on a separate element, so the two never
  // conflict: each only fires while focus is inside its own panel.
  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    clearSelection();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitGraderForm({ correction, confidence, errorText });
  });

  dom.graderContent.appendChild(form);
  const selectedType = state.selectedType;
  renderTypeDescriptions(selectedType);
  renderFeedback();
}

function renderLockedGrader(segment, annotation) {
  const panel = document.createElement('div');
  panel.className = 'locked-attempt';
  const selected = document.createElement('blockquote');
  selected.className = 'selected-evidence';
  selected.textContent = keepMathTogether(segment.text);
  panel.appendChild(selected);
  const title = document.createElement('strong');
  const detail = document.createElement('p');
  if (annotation) {
    const type = errorTypeById(annotation.type);
    title.textContent = 'Scored attempt locked';
    detail.textContent = `${type ? type.shortName : 'Unknown type'} at ${annotation.confidence}% confidence.`;
    panel.append(title, detail);
    const correction = document.createElement('blockquote');
    correction.className = 'locked-correction';
    correction.textContent = annotation.correction;
    panel.appendChild(correction);
  } else {
    title.textContent = 'Case answers revealed';
    detail.textContent = 'New marks in this case would not measure unaided detection, so grading is locked here. Choose an unrevealed case for new scored practice.';
    panel.append(title, detail);
  }
  dom.graderContent.appendChild(panel);
}

function renderTypeDescriptions(typeId) {
  const description = byId('type-description');
  if (!description) return;
  const type = typeId ? errorTypeById(typeId) : null;
  description.textContent = type ? `${type.description} ${type.studentCue}` : 'Choose the failure mode that best explains why this exact step is faulty.';
}

function renderDemoGrader(segment) {
  const panel = document.createElement('div');
  panel.className = 'demo-grader';
  const action = JUDGE_DEMO_SCRIPT.actions.find((item) => item.segmentId === segment.id);
  const annotation = annotationForSegment(activeCase().id, segment.id);
  const title = document.createElement('strong');
  title.textContent = state.demo.active ? 'Show me tour is grading this step' : 'Show me tour evidence';
  const text = document.createElement('p');
  text.textContent = segment.text;
  panel.append(title, text);
  if (action && annotation) {
    const scriptLine = document.createElement('p');
    scriptLine.textContent = action.note;
    panel.appendChild(scriptLine);
  }
  if (annotation) {
    const detail = document.createElement('p');
    detail.className = 'demo-correction';
    detail.textContent = annotation.correction;
    panel.appendChild(detail);
  }
  const back = makeButton('button secondary-action', 'Return to my evidence', returnToStudentEvidence);
  panel.appendChild(back);
  dom.graderContent.appendChild(panel);
}

function submitGraderForm({ correction, confidence, errorText }) {
  const caseData = activeCase();
  const segment = caseData.segments.find((item) => item.id === state.selectedSegmentId);
  const typeInput = dom.graderContent.querySelector('input[name="error-type"]:checked');
  if (!segment) return;
  if (annotationForSegment(caseData.id, segment.id) || caseIsRevealed(caseData.id)) {
    errorText.textContent = 'This scored attempt is locked because feedback or case answers have already been revealed.';
    return;
  }
  const typeInputs = Array.from(dom.graderContent.querySelectorAll('input[name="error-type"]'));
  let firstInvalid = null;
  if (!typeInput) {
    errorText.textContent = 'Choose an error type before submitting.';
    for (const input of typeInputs) input.setAttribute('aria-invalid', 'true');
    firstInvalid = typeInputs[0] || null;
  } else {
    for (const input of typeInputs) input.removeAttribute('aria-invalid');
  }
  if (!state.confidenceTouched) {
    errorText.textContent = typeInput
      ? 'Choose your confidence from 50 to 100 before submitting. Move the slider or use the arrow keys.'
      : 'Choose an error type, set your confidence from 50 to 100, and write a correction of at least 12 characters.';
    confidence.setAttribute('aria-invalid', 'true');
    firstInvalid = firstInvalid || confidence;
  } else {
    confidence.removeAttribute('aria-invalid');
  }
  if (correction.value.trim().length < 12) {
    errorText.textContent = typeInput
      ? 'Write a correction of at least 12 characters so the repair is explicit.'
      : 'Choose an error type and write a correction of at least 12 characters.';
    correction.setAttribute('aria-invalid', 'true');
    firstInvalid = firstInvalid || correction;
  } else {
    correction.removeAttribute('aria-invalid');
  }
  if (firstInvalid) {
    firstInvalid.focus();
    return;
  }
  const annotation = {
    id: `${caseData.id}:${segment.id}:${new Date().toISOString()}`,
    caseId: caseData.id,
    segmentId: segment.id,
    type: typeInput.value,
    correction: correction.value.trim(),
    confidence: clampConfidence(confidence.value),
    at: new Date().toISOString(),
    source: 'student'
  };
  state.progress.annotations = state.progress.annotations.filter((item) => !(item.caseId === caseData.id && item.segmentId === segment.id));
  state.progress.annotations.push(annotation);
  persistProgress();
  state.selectedType = annotation.type;
  state.confidenceTouched = false;
  announce('Annotation submitted. Feedback is available below the grading form.');
  renderAll();
  strikeSegment(annotation.segmentId);
  const feedbackCard = dom.feedbackPanel.querySelector('.feedback-card');
  if (feedbackCard) {
    feedbackCard.focus({ preventScroll: true });
    feedbackCard.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
  }
}

function renderFeedback() {
  clearChildren(dom.feedbackPanel);
  const caseData = activeCase();
  const annotation = state.selectedSegmentId ? annotationForSegment(caseData.id, state.selectedSegmentId) : null;
  const outcome = annotationOutcome(caseData, annotation);
  if (!outcome) {
    if (!state.selectedSegmentId || caseIsRevealed(caseData.id) || state.viewMode === 'demo') return;
    const quiet = document.createElement('p');
    quiet.className = 'feedback-quiet';
    quiet.textContent = 'Feedback appears here after an annotation.';
    dom.feedbackPanel.appendChild(quiet);
    return;
  }
  const card = document.createElement('div');
  card.className = `feedback-card ${outcome.detectionCorrect ? 'feedback-good' : 'feedback-warning'}`;
  card.tabIndex = -1;
  const title = document.createElement('strong');
  title.textContent = outcome.detectionCorrect ? 'Correct faulty step' : 'False alarm';
  const detail = document.createElement('p');
  if (outcome.detectionCorrect) {
    detail.textContent = outcome.typeCorrect
      ? outcome.typeIsPrimary
        ? `The error type is also correct. Expected ${outcome.expectedTypeName}.`
        : `${outcome.chosenTypeName} is a defensible label for this step and earns full type credit. The primary label is ${outcome.expectedTypeName}.`
      : `The step is faulty, but the type is ${outcome.expectedTypeName}, not ${outcome.chosenTypeName}.`;
  } else {
    detail.textContent = 'This step is clean in the seeded answer. False alarms lower precision even when the skepticism is useful.';
  }
  card.append(title, detail);
  if (outcome.detectionCorrect) card.insertAdjacentHTML('beforeend', INK_TICK);
  if (outcome.conceptCheck) {
    if (outcome.conceptCheck.totalCount) card.append(conceptChecklist(outcome.conceptCheck));
    card.append(referenceRepair(outcome.segment.fault.correction));
  }
  dom.feedbackPanel.appendChild(card);
}

// A word search is evidence about vocabulary, not about meaning, so it is shown as a list the
// student reads next to the reference repair and never as a grade.
function conceptChecklist(check) {
  const section = document.createElement('div');
  section.className = 'concept-checklist';
  const title = document.createElement('strong');
  title.textContent = 'Key Concept Checklist (rubric terms matched)';
  const count = document.createElement('p');
  count.className = 'concept-count';
  count.textContent = `${rubricTermsLabel(check.matchedCount, check.totalCount)} rubric terms matched. Not scored.`;
  const list = document.createElement('ul');
  for (const item of check.items) {
    const row = document.createElement('li');
    row.className = item.matched ? 'concept-matched' : 'concept-unmatched';
    row.textContent = `${item.matched ? 'Matched' : 'Not matched'}: ${item.label}`;
    list.appendChild(row);
  }
  const note = document.createElement('p');
  note.className = 'concept-note';
  note.textContent = 'Keyword overlap cannot judge whether an explanation is correct. Compare your reasoning with the reference repair.';
  section.append(title, count, list, note);
  return section;
}

function referenceRepair(text) {
  const reference = document.createElement('div');
  reference.className = 'expert-repair';
  const title = document.createElement('strong');
  title.textContent = 'Reference Repair';
  const body = document.createElement('p');
  body.textContent = text;
  reference.append(title, body);
  return reference;
}

// Revealing a case is a one way step for that case, so Finish always asks first, whether or not
// the case has marks. Demo mode never finishes a case manually: the scripted tour reveals only
// its own case.
function requestFinishCase() {
  if (state.viewMode === 'demo') return;
  const caseData = activeCase();
  if (caseIsRevealed(caseData.id)) return;
  if (state.finishPromptCaseId !== caseData.id) {
    state.finishPromptCaseId = caseData.id;
    renderFinishPrompt(caseData);
    const marked = latestAnnotationsBySegment(activeAnnotations(), caseData.id).size;
    announce(marked === 0
      ? 'This case has no marks yet. Confirm that every step is correct, or keep grading.'
      : 'Confirm that you want to finish this case and reveal its answers, or keep grading.');
  }
  dom.finishConfirmCancel.focus();
}

function finishActiveCase() {
  // Demo mode never finishes a case through this path. The scripted tour marks its own
  // case revealed directly, so a manual finish here would only expose an answer key.
  if (state.viewMode === 'demo') return;
  const caseData = activeCase();
  if (caseIsRevealed(caseData.id)) return;
  state.caseRevealed[caseData.id] = true;
  state.progress.completedCases[caseData.id] = new Date().toISOString();
  if (!Array.isArray(state.progress.completionOrder)) state.progress.completionOrder = [];
  if (!state.progress.completionOrder.includes(caseData.id)) state.progress.completionOrder.push(caseData.id);
  persistProgress();
  const evaluation = evaluateCaseAttempt(caseData, activeAnnotations());
  state.finishPromptCaseId = null;
  renderAll();
  const outcome = evaluation.faultCount === 0
    ? 'This case had no seeded faults.'
    : `${countLabel(evaluation.missedFaults, 'missed fault is', 'missed faults are')} now revealed.`;
  announce(`Case review complete. Score ${evaluation.overall} percent. ${outcome}`);
  // Finish is disabled once the case is revealed, so focus moves to the answers that were revealed.
  dom.faultDistribution.focus({ preventScroll: true });
  dom.faultDistribution.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
}

function renderDashboard() {
  const annotations = activeAnnotations();
  const portfolio = evaluatePortfolio(CASES, annotations, activeCompletedCases());
  const dashboard = document.querySelector('.progress-dashboard');
  if (dashboard) {
    dashboard.classList.toggle('dashboard-empty', portfolio.attemptedCases === 0);
  }
  const totalCaseCount = CASES.length;
  dom.evidenceMode.textContent = state.viewMode === 'demo'
    ? 'Show me tour evidence. These annotations stay separate from your stored student evidence.'
    : `Student evidence stored locally in this browser. Headline score pools ${portfolio.revealedCases} of ${totalCaseCount} cases revealed.`;
  setText(dom.scoreOverall, rateLabel(portfolio.overall));
  setText(dom.scorePrecision, rateLabel(portfolio.precision));
  setText(dom.scoreRecall, rateLabel(portfolio.recall));
  setText(dom.scoreType, rateLabel(portfolio.typeAccuracy));
  setText(dom.scoreTerms, rubricTermsLabel(portfolio.rubricTermsMatched, portfolio.rubricTermsTotal));
  setText(dom.scoreCalibration, rateLabel(portfolio.calibrationScore));
  setText(dom.scoreFalseAlarm, rateLabel(portfolio.falseAlarmRate === null ? null : Math.round((100 - portfolio.falseAlarmRate) * 10) / 10));
  if (dom.calibrationFeedback) {
    const feedback = state.viewMode === 'student' ? calibrationFeedback(annotations, CASES) : null;
    dom.calibrationFeedback.textContent = feedback ? feedback.message : '';
    dom.calibrationFeedback.hidden = !feedback;
  }
  renderRadar(portfolio.blindSpots, portfolio.unfinished);
  renderTypeTable(portfolio);
  renderTrajectory();
  renderCaseResults(portfolio);
  renderRecommendation();
  if (!state.demo.active && state.viewMode === 'student') updateStorageState();
}

function renderRadar(spots, unfinished) {
  const values = spots.map((spot) => spot.untested ? 0 : spot.catchRate);
  const cx = 160;
  const cy = 124;
  const radius = 86;
  const rings = [0.25, 0.5, 0.75, 1].map((fraction) => `<polygon class="radar-ring" points="${radarRingPoints(spots.length, cx, cy, radius * fraction)}"></polygon>`).join('');
  const axes = radarAxisLines(spots.length, cx, cy, radius).map((line) => `<line class="radar-axis" x1="${line.x1}" y1="${line.y1}" x2="${line.x2}" y2="${line.y2}"></line>`).join('');
  const polygon = radarPolygonPoints(values, cx, cy, radius);
  const labels = spots.map((spot, index) => {
    const point = radarPoint(cx, cy, radius + 24, index, spots.length);
    const anchor = point.x < cx - 15 ? 'end' : point.x > cx + 15 ? 'start' : 'middle';
    // A long label beside the chart breaks onto a second line, because one line runs past the card.
    const split = anchor !== 'middle' && spot.name.length > 14 ? spot.name.lastIndexOf(' ') : -1;
    const lines = split > 0 ? [spot.name.slice(0, split), spot.name.slice(split + 1)] : [spot.name];
    const text = lines.map((line, row) => `<tspan x="${point.x}" dy="${row ? '1.15em' : 0}">${escapeHtml(line)}</tspan>`).join(' ');
    return `<text class="radar-label" x="${point.x}" y="${point.y}" text-anchor="${anchor}">${text}</text>`;
  }).join('');
  const dots = spots.map((spot, index) => {
    const value = values[index];
    const point = radarPoint(cx, cy, radius * value, index, spots.length);
    const status = spot.untested ? 'untested' : `${spot.catchPercent}%`;
    const dotClass = spot.untested ? 'radar-dot radar-dot-untested' : 'radar-dot';
    return `<circle class="${dotClass}" style="--type-color:${spot.color}" cx="${point.x}" cy="${point.y}" r="4"><title>${escapeHtml(spot.name)} ${escapeHtml(status)}</title></circle>`;
  }).join('');
  dom.radarChart.innerHTML = `${rings}${axes}<polygon class="radar-value" points="${polygon}"></polygon>${dots}${labels}`;
  const baseSummary = blindSpotSummary(spots);
  const waiting = unfinished && unfinished.caught > 0 ? unfinishedCatchLabel(unfinished) : '';
  let summary = [baseSummary, waiting].filter(Boolean).join(' ');
  if (spots.some((spot) => spot.untested)) {
    summary = `${summary} Hollow center points mark categories not yet tested.`;
  }
  dom.radarChart.setAttribute('aria-label', summary);
  setText(dom.radarSummary, summary);
}

function renderTypeTable(portfolio) {
  clearChildren(dom.typeTableBody);
  for (const spot of portfolio.blindSpots) {
    const row = document.createElement('tr');
    row.setAttribute('role', 'row');
    const cells = [
      ['Type', spot.name],
      ['Caught and typed', blindSpotCaughtLabel(spot)],
      ['Catch rate', spot.untested ? 'not measured' : `${spot.catchPercent}%${spot.blindSpot ? ', blind spot' : ''}`],
      ['Wrong type', String(spot.wrongType)],
      ['False flags', String(spot.falseFlags)]
    ];
    cells.forEach(([label, value], index) => {
      const cell = document.createElement(index === 0 ? 'th' : 'td');
      cell.textContent = value;
      if (index === 0) {
        cell.scope = 'row';
        cell.setAttribute('role', 'rowheader');
      } else {
        cell.dataset.label = label;
        cell.setAttribute('role', 'cell');
      }
      row.appendChild(cell);
    });
    row.className = spot.blindSpot ? 'blind-row' : '';
    dom.typeTableBody.appendChild(row);
  }
  const waiting = portfolio.unfinishedCases > 0;
  dom.typeTableNote.hidden = !waiting;
  if (waiting) dom.typeTableNote.textContent = unfinishedMarksLabel(portfolio.unfinished);
}

function renderTrajectory() {
  if (!dom.trajectoryContent) return;
  clearChildren(dom.trajectoryContent);
  const trajectory = computeMasteryTrajectory(CASES, activeAnnotations(), activeCompletedCases(), activeCompletionOrder());
  const summary = document.createElement('p');
  summary.className = 'trajectory-summary';
  summary.textContent = trajectory.summary;
  dom.trajectoryContent.appendChild(summary);
  if (!trajectory.ready) return;

  const deltaClass = (value) => {
    if (value === null) return 'trajectory-delta';
    if (value > 0) return 'trajectory-delta trajectory-delta-positive';
    if (value < 0) return 'trajectory-delta trajectory-delta-negative';
    return 'trajectory-delta';
  };
  const deltas = document.createElement('div');
  deltas.className = 'trajectory-deltas';
  const cards = [
    ['Calibration change', formatDeltaPoints(trajectory.overallDelta), deltaClass(trajectory.overallDelta)],
    ['Catch-rate change', formatDeltaPoints(trajectory.catchRateDelta), deltaClass(trajectory.catchRateDelta)],
    ['Confidence calibration change', formatDeltaPoints(trajectory.calibrationDelta), deltaClass(trajectory.calibrationDelta)]
  ];
  for (const [label, value, className] of cards) {
    const item = document.createElement('article');
    item.className = className;
    const caption = document.createElement('span');
    caption.textContent = label;
    const figure = document.createElement('strong');
    figure.textContent = value;
    item.append(caption, figure);
    deltas.appendChild(item);
  }
  dom.trajectoryContent.appendChild(deltas);

  const trail = document.createElement('ol');
  trail.className = 'trajectory-trail';
  trail.setAttribute('aria-label', 'Completed cases in order');
  for (const entry of trajectory.history) {
    const step = document.createElement('li');
    step.className = 'trajectory-step';
    const name = document.createElement('span');
    name.textContent = `${entry.order}. ${entry.title}${entry.isCleanCase ? ' (clean)' : ''}`;
    const score = document.createElement('b');
    score.textContent = `${entry.overall}%`;
    step.append(name, score);
    trail.appendChild(step);
  }
  dom.trajectoryContent.appendChild(trail);

  const focus = document.createElement('p');
  focus.className = 'trajectory-focus';
  focus.textContent = trajectory.practiceFocus;
  dom.trajectoryContent.appendChild(focus);
}

function renderCaseResults(portfolio) {
  clearChildren(dom.caseResults);
  if (!portfolio.evaluations.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state compact';
    empty.textContent = 'No case evidence yet. Finish a grading pass or tap Show me to see the scoring model.';
    dom.caseResults.appendChild(empty);
    return;
  }
  for (const evaluation of portfolio.evaluations) {
    const card = document.createElement('article');
    card.className = 'case-result-card';
    const title = document.createElement('strong');
    title.textContent = evaluation.title;
    const detail = document.createElement('span');
    detail.textContent = `${caughtFaultLabel(evaluation, caseIsRevealed(evaluation.caseId))} · ${countLabel(evaluation.falsePositives, 'false alarm', 'false alarms')} · ${countLabel(evaluation.wrongType, 'wrong type mark', 'wrong type marks')}`;
    const meter = document.createElement('div');
    meter.className = 'result-meter';
    const measured = caseIsRevealed(evaluation.caseId) && evaluation.overall !== null;
    meter.innerHTML = `<span style="width:${measured ? Math.max(2, evaluation.overall) : 0}%"></span>`;
    const score = document.createElement('b');
    score.textContent = measured ? `${evaluation.overall}%` : 'Hidden until reveal';
    card.append(title, detail, meter, score);
    dom.caseResults.appendChild(card);
  }
}

function renderRecommendation() {
  const recommendation = nextPracticeRecommendation(CASES, activeAnnotations(), activeCompletedCases());
  clearChildren(dom.recommendation);
  const text = document.createElement('p');
  text.textContent = recommendation.message;
  dom.recommendation.appendChild(text);
  if (recommendation.caseId) {
    dom.recommendation.appendChild(makeButton('button secondary-action', 'Open recommended case', () => selectCase(recommendation.caseId)));
  }
}

function startJudgeDemo() {
  stopDemoTimer();
  state.viewMode = 'demo';
  state.demo.active = true;
  state.demo.complete = false;
  state.demo.completedAt = null;
  state.demo.revealedCases = {};
  state.demo.annotations = [];
  state.demo.index = 0;
  state.demo.note = 'Tap Catch first error to see the red-pen loop, then the tour continues.';
  state.activeCaseId = JUDGE_DEMO_SCRIPT.caseId;
  state.selectedSegmentId = null;
  state.selectedType = null;
  state.confidenceTouched = false;
  state.finishPromptCaseId = null;
  renderAll();
  dom.catchFirstError.focus();
  announce('Show me tour ready. Catch the first error to begin.');
}

function scheduleDemoStep(delay = prefersReducedMotion() ? 120 : 3000) {
  state.demo.timer = window.setTimeout(runDemoStep, delay);
}

function applyDemoAction(action) {
  const annotation = createDemoAnnotation(action, state.demo.index);
  state.demo.annotations = state.demo.annotations.filter((item) => !(item.caseId === annotation.caseId && item.segmentId === annotation.segmentId));
  state.demo.annotations.push(annotation);
  state.selectedSegmentId = annotation.segmentId;
  state.selectedType = annotation.type;
  state.demo.note = action.note;
  state.demo.index += 1;
  state.finishPromptCaseId = null;
  return annotation;
}

function catchFirstError() {
  if (state.viewMode !== 'demo' || !state.demo.active || state.demo.index !== 0) return;
  const action = JUDGE_DEMO_SCRIPT.actions[0];
  if (!action) return;
  stopDemoTimer();
  state.finishPromptCaseId = null;
  const annotation = applyDemoAction(action);
  const evaluation = evaluateCaseAttempt(activeCase(), state.demo.annotations);
  const precision = evaluation.precision === null ? 'Not measured' : `${evaluation.precision}%`;
  state.demo.note = `First error caught. Precision ${precision}. The plain-English check is open.`;
  renderAll();
  const card = strikeSegment(annotation.segmentId);
  if (card) {
    card.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  }
  const feedbackCard = dom.feedbackPanel.querySelector('.feedback-card');
  if (feedbackCard) {
    window.setTimeout(() => {
      if (!feedbackCard.isConnected) return;
      feedbackCard.focus({ preventScroll: true });
      feedbackCard.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
    }, prefersReducedMotion() ? 0 : 550);
  }
  announce(`First error caught. Precision ${precision}. Feedback is open.`);
  scheduleDemoStep(prefersReducedMotion() ? 120 : 3200);
}

function runDemoStep() {
  const action = JUDGE_DEMO_SCRIPT.actions[state.demo.index];
  if (!action) {
    state.demo.active = false;
    state.demo.complete = true;
    state.demo.revealedCases[JUDGE_DEMO_SCRIPT.caseId] = true;
    state.demo.note = 'Show me tour complete. The scores below were computed by the same deterministic engine used for student work.';
    state.finishPromptCaseId = null;
    renderAll();
    announce('Show me tour complete. Tour results are visible.');
    if (dom.calibrationHeading) {
      dom.calibrationHeading.setAttribute('tabindex', '-1');
      dom.calibrationHeading.focus({ preventScroll: true });
      dom.calibrationHeading.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    }
    return;
  }
  applyDemoAction(action);
  renderAll();
  strikeSegment(action.segmentId);
  announce(action.note);
  scheduleDemoStep();
}

function stopDemoTimer() {
  if (state.demo.timer) window.clearTimeout(state.demo.timer);
  state.demo.timer = null;
}

function returnToStudentEvidence() {
  stopDemoTimer();
  state.viewMode = 'student';
  state.demo.active = false;
  state.demo.note = '';
  state.selectedSegmentId = null;
  state.selectedType = null;
  state.confidenceTouched = false;
  state.feedback = null;
  state.finishPromptCaseId = null;
  state.activeCaseId = (findCase(state.progress.activeCaseId) || CASES[0]).id;
  renderAll();
  dom.demoButton.focus();
  announce('Returned to stored student evidence.');
}

function renderDemoBanner() {
  const visible = state.viewMode === 'demo';
  dom.demoBanner.hidden = !visible;
  dom.catchFirstError.hidden = !visible || !state.demo.active || state.demo.index !== 0;
  dom.catchFirstError.disabled = dom.catchFirstError.hidden;
  if (visible) {
    setText(dom.demoNote, state.demo.note || JUDGE_DEMO_SCRIPT.description);
  }
}

function resetStudentProgress() {
  if (state.viewMode === 'demo') returnToStudentEvidence();
  const ok = window.confirm('Reset all local Redpen annotations in this browser? This cannot be undone.');
  if (!ok) return;
  state.progress.annotations = [];
  state.progress.completedCases = {};
  state.progress.completionOrder = [];
  state.progress.studentCode = '';
  state.caseRevealed = {};
  state.selectedSegmentId = null;
  state.selectedType = null;
  state.confidenceTouched = false;
  state.feedback = null;
  persistProgress();
  renderAll();
  announce('Local Redpen evidence reset.');
}

function downloadReport(kind) {
  const progress = state.viewMode === 'demo'
    ? {
      ...state.progress,
      annotations: state.demo.annotations,
      completedCases: state.demo.complete ? { [JUDGE_DEMO_SCRIPT.caseId]: state.demo.completedAt || new Date().toISOString() } : {}
    }
    : state.progress;
  const now = new Date();
  const stamp = now.toISOString().slice(0, 10);
  const studentCode = state.viewMode === 'student' ? sanitizeStudentCode(state.progress.studentCode || '') : '';
  const names = exportFileNames(stamp, studentCode);
  let content = '';
  let type = 'text/plain';
  let filename = '';
  if (kind === 'csv') {
    content = buildCsvReport(CASES, progress.annotations, progress.completedCases || {}, studentCode);
    type = 'text/csv;charset=utf-8';
    filename = names.csv;
  } else if (kind === 'json') {
    content = buildJsonReport(CASES, progress, now.toISOString());
    type = 'application/json;charset=utf-8';
    filename = names.json;
  } else {
    content = buildMarkdownReport(CASES, progress, now.toISOString());
    type = 'text/markdown;charset=utf-8';
    filename = names.markdown;
  }
  downloadText(content, type, filename);
  announce(`${filename} downloaded.`);
}

function downloadText(content, type, filename) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// A pending announcement timer is cleared before a new one is scheduled, so rapid successive
// messages never fire out of order or drop the latest one. The 20ms delay lets the empty string
// register as a change in the live region before the new message arrives.
let announceTimer = null;
function announce(message) {
  dom.liveRegion.textContent = '';
  if (announceTimer !== null) window.clearTimeout(announceTimer);
  announceTimer = window.setTimeout(() => {
    announceTimer = null;
    dom.liveRegion.textContent = message;
  }, 20);
}

function registerServiceWorker() {
  const ready = 'Available offline.';
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(window.location.protocol)) {
    dom.swState.textContent = window.location.protocol === 'file:'
      ? ready
      : 'Service worker unavailable in this browser.';
    return;
  }
  navigator.serviceWorker.register('./sw.js').then(() => navigator.serviceWorker.ready).then(() => {
    dom.swState.textContent = ready;
  }).catch(() => {
    dom.swState.textContent = 'Offline cache could not install in this browser context.';
  });
}

function isEditableTarget(target) {
  if (!target || !target.closest) return false;
  return Boolean(target.closest('textarea, select, input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="password"], input[type="number"], input[type="range"], [contenteditable="true"]'));
}

function anyDialogOpen() {
  return Boolean(document.querySelector('dialog[open]'));
}

function selectErrorTypeByIndex(index) {
  if (index < 0 || index >= ERROR_TYPES.length) return false;
  const input = dom.graderContent.querySelectorAll('input[name="error-type"]')[index];
  if (!input) return false;
  input.checked = true;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.focus();
  return true;
}

function stepSegment(direction) {
  const caseData = activeCase();
  if (!caseData.segments.length) return;
  let currentIndex = -1;
  if (state.selectedSegmentId) {
    currentIndex = caseData.segments.findIndex((segment) => segment.id === state.selectedSegmentId);
  }
  let nextIndex;
  if (currentIndex === -1) {
    nextIndex = direction > 0 ? 0 : caseData.segments.length - 1;
  } else {
    nextIndex = Math.max(0, Math.min(caseData.segments.length - 1, currentIndex + direction));
  }
  if (nextIndex === currentIndex) return;
  const nextSegment = caseData.segments[nextIndex];
  if (nextSegment) selectSegment(nextSegment.id);
}

function toggleShortcutsDialog() {
  const dialog = dom.shortcutsDialog;
  if (!dialog) return;
  if (dialog.open) {
    dialog.close();
  } else {
    dialog.showModal();
  }
}

document.addEventListener('keydown', (event) => {
  const shortcutsDialog = dom.shortcutsDialog;
  const shortcutsOpen = Boolean(shortcutsDialog && shortcutsDialog.open);

  // The ? key toggles the shortcuts panel. It works to close the panel even while the panel is
  // open, but never fires while the user is typing in a field or while a different dialog owns
  // the screen.
  if (event.key === '?' && !event.altKey && !event.ctrlKey && !event.metaKey) {
    if (isEditableTarget(event.target)) return;
    if (anyDialogOpen() && !shortcutsOpen) return;
    event.preventDefault();
    toggleShortcutsDialog();
    return;
  }

  // Once the shortcuts panel is open it owns the keyboard. Escape closes it natively.
  if (shortcutsOpen) return;

  // No global shortcut fires while a modal dialog is open or while the user is typing.
  if (anyDialogOpen()) return;
  if (isEditableTarget(event.target)) return;

  // Alt + 1 through 6 picks an error type from anywhere on the page.
  if (event.altKey && !event.ctrlKey && !event.metaKey) {
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code || '');
    if (!digit) return;
    if (selectErrorTypeByIndex(Number(digit[1]) - 1)) event.preventDefault();
    return;
  }

  if (event.altKey || event.ctrlKey || event.metaKey) return;

  // Plain 1 through 6 picks an error type while the grading form is open.
  const digit = /^(?:Digit|Numpad)([1-6])$/.exec(event.code || '');
  if (digit) {
    if (selectErrorTypeByIndex(Number(digit[1]) - 1)) event.preventDefault();
    return;
  }

  // J and K step to the next and previous solution segment.
  if (event.key === 'j' || event.key === 'J') {
    event.preventDefault();
    stepSegment(1);
    return;
  }
  if (event.key === 'k' || event.key === 'K') {
    event.preventDefault();
    stepSegment(-1);
  }
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initialize, { once: true });
} else {
  initialize();
}
