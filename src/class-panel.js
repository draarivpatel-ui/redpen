import { buildNode, bindPanel, keepMathTogether } from './panel-dom.js';
import { CLASS_LIMITS, SYNTHETIC_CLASS_LABEL, buildClassCsv, buildClassMarkdown, buildDiscussionPromptMarkdown, buildReteachCardData, classCases, classFileNames, gapLabel, mergeStudentReports, parseStudentReport, percentLabel, reteachHeadline, reteachReason, summarizeClass, syntheticClassReports } from './class-insight.js';
import { countLabel } from './scoring.js';

// The Class insight dialog. Reports live in memory only, so closing the tab forgets the class.
//   host.cases()   every case this browser knows, built in and custom
//   host.download(content, type, name)
export function createClassPanel(dialog, opener, host) {
  const find = (id) => dialog.querySelector(`#${id}`);
  const status = find('class-status');
  const problems = find('class-problems');
  const results = find('class-results');
  const picker = find('class-case');
  const badge = find('class-badge');
  let reports = [];
  let synthetic = false;
  let summary = null;
  let projectorBlind = false;
  let copiedTimer = null;

  function setProblems(messages) {
    problems.replaceChildren(...messages.map((message) => buildNode('li', { text: message })));
  }

  function figure(label, value) {
    return buildNode('div', {}, [buildNode('dt', { text: label }), buildNode('dd', { text: value })]);
  }

  function rateCell(label, value, tone) {
    const cell = buildNode('td', { role: 'cell', 'data-label': label }, [buildNode('span', { text: percentLabel(value) })]);
    if (value !== null) {
      const bar = buildNode('span', { className: `rate-bar rate-${tone}`, 'aria-hidden': 'true' }, [buildNode('span')]);
      bar.firstChild.style.width = `${value}%`;
      cell.append(bar);
    }
    return cell;
  }

  function stepRow(step) {
    const textCell = (label, text) => buildNode('td', { role: 'cell', 'data-label': label, text });
    return buildNode('tr', { role: 'row', className: step === summary.reteach ? 'reteach-row' : '' }, [
      buildNode('th', { scope: 'row', role: 'rowheader' }, [
        buildNode('span', { className: 'class-step', text: step.label }),
        buildNode('span', { className: 'class-step-text', text: keepMathTogether(step.text) }),
        buildNode('span', { className: 'class-step-key', text: step.faulty ? `Seeded error, ${step.typeName}` : 'Correct step' })
      ]),
      textCell('Flagged', `${step.flagged} of ${summary.students}`),
      rateCell('Catch rate', step.catchRate, 'catch'),
      rateCell('False-alarm rate', step.falseAlarmRate, 'alarm'),
      textCell('Mean confidence', percentLabel(step.meanConfidence)),
      textCell('Overconfidence gap', gapLabel(step.gap))
    ]);
  }

  function renderReteachCard(chosen) {
    const card = find('reteach-card');
    const data = summary ? buildReteachCardData(summary, chosen, { synthetic }) : null;
    card.hidden = !data;
    if (!data) {
      dialog.classList.remove('projector-blind');
      return;
    }
    find('reteach-card-prompt').textContent = data.prompt;
    find('reteach-card-step').textContent = keepMathTogether(data.stepText);
    // Source packet and code are the student-safe material needed to judge the claim blind.
    const sourceEl = find('reteach-card-source');
    const sourceParts = [];
    if (Array.isArray(data.sourcePacket) && data.sourcePacket.length) {
      sourceParts.push(buildNode('p', { className: 'reteach-card-source-label', text: 'Source packet' }));
      for (const source of data.sourcePacket) {
        sourceParts.push(buildNode('p', { className: 'reteach-card-source-item', text: source }));
      }
    }
    if (typeof data.code === 'string' && data.code) {
      sourceParts.push(buildNode('p', { className: 'reteach-card-source-label', text: 'Code' }));
      sourceParts.push(buildNode('pre', { className: 'reteach-card-source-code', text: data.code }));
    }
    sourceEl.replaceChildren(...sourceParts);
    sourceEl.hidden = sourceParts.length === 0;
    // In blind projection mode the stats row (catch rate, mean confidence, gap) identifies the
    // step as faulty and must be hidden. After Reveal, or when not projecting, it is shown.
    find('reteach-card-stats').hidden = projectorBlind;
    if (!projectorBlind) {
      find('reteach-card-stats').replaceChildren(
        figure(data.rateLabel, data.rateValue),
        figure('Mean confidence', data.meanConfidence),
        figure('Overconfidence gap', data.gap)
      );
    }
    find('reteach-card-question').textContent = data.discussionQuestion;
    find('reteach-card-type').textContent = data.faulty ? `Seeded error: ${data.typeName}` : 'Correct step';
    find('reteach-card-repair').textContent = data.repair || '';
    find('reteach-card-answer').hidden = projectorBlind;
    const projectBtn = find('reteach-card-project');
    projectBtn.textContent = projectorBlind ? 'Reveal reference repair' : 'Project for class';
    projectBtn.setAttribute('aria-pressed', projectorBlind ? 'true' : 'false');
    // Strictly isolate the student-facing view: when blind, the dialog shows only the reteach
    // card. The keyed class table, class figures, and legacy reteach block are hidden via CSS.
    dialog.classList.toggle('projector-blind', projectorBlind);
  }

  function render() {
    const available = classCases(host.cases(), reports);
    if (synthetic) badge.textContent = SYNTHETIC_CLASS_LABEL;
    badge.hidden = !synthetic;
    results.hidden = available.length === 0;
    find('class-clear').disabled = reports.length === 0;
    if (!available.length) {
      summary = null;
      find('reteach-card').hidden = true;
      dialog.classList.remove('projector-blind');
      return;
    }
    const chosen = available.find((caseData) => caseData.id === picker.value) || available[0];
    picker.replaceChildren(...available.map((caseData) => buildNode('option', { value: caseData.id, text: caseData.title })));
    picker.value = chosen.id;
    summary = summarizeClass(chosen, reports);
    find('class-reteach-heading').textContent = reteachHeadline(summary);
    const { reteach } = summary;
    find('class-reteach-body').replaceChildren(...[
      buildNode('p', { text: reteachReason(summary) }),
      reteach && buildNode('blockquote', { className: 'selected-evidence', text: keepMathTogether(reteach.text) }),
      reteach?.repair && buildNode('p', { className: 'class-repair', text: reteach.repair })
    ].filter(Boolean));
    renderReteachCard(chosen);
    find('class-figures').replaceChildren(
      figure('Students finished', String(summary.students)),
      figure('Catch rate', percentLabel(summary.catchRate)),
      figure('False-alarm rate', percentLabel(summary.falseAlarmRate)),
      figure('Mean confidence', percentLabel(summary.meanConfidence)),
      figure('Overconfidence gap', gapLabel(summary.gap))
    );
    find('class-table-body').replaceChildren(...summary.steps.map(stepRow));
    const waiting = find('class-unfinished');
    waiting.hidden = summary.unfinished === 0;
    waiting.textContent = `${countLabel(summary.unfinished, 'student has', 'students have')} started this case without finishing it. Those marks are not counted.`;
  }

  // Empties every stale rendered node in the class results area. Hiding alone is not enough:
  // print CSS must never resurrect a previous class's rows, badge, or reteach card.
  function emptyClassResults() {
    find('class-table-body').replaceChildren();
    find('class-figures').replaceChildren();
    find('class-reteach-body').replaceChildren();
    find('reteach-card-prompt').textContent = '';
    find('reteach-card-step').textContent = '';
    find('reteach-card-stats').replaceChildren();
    find('reteach-card-question').textContent = '';
    find('reteach-card-type').textContent = '';
    find('reteach-card-repair').textContent = '';
    find('reteach-card-source').replaceChildren();
    find('reteach-card').hidden = true;
    find('class-reteach-heading').textContent = 'Reteach';
    badge.textContent = '';
    badge.hidden = true;
    results.hidden = true;
    dialog.classList.remove('projector-blind');
  }

  async function addFiles(files) {
    const accepted = [];
    const messages = [];
    for (const file of files) {
      const parsed = file.size > CLASS_LIMITS.reportBytes
        ? { ok: false, message: 'The file is too large to be a Redpen report.' }
        : parseStudentReport(await file.text().catch(() => ''), host.cases());
      if (!parsed.ok) {
        messages.push(`${file.name} was skipped. ${parsed.message}`);
        continue;
      }
      accepted.push(parsed.report);
      if (parsed.report.unknownCases) {
        messages.push(`${file.name} also covers ${countLabel(parsed.report.unknownCases, 'custom case', 'custom cases')} not saved in this browser. Import the case file to include it.`);
      }
    }
    if (accepted.length) {
      // Real reports never join the made-up class.
      const merged = mergeStudentReports(synthetic ? [] : reports, accepted);
      reports = merged.reports;
      synthetic = false;
      if (merged.repeated) messages.push(`${countLabel(merged.repeated, 'report repeats', 'reports repeat')} a student already in the class. The newer one counts.`);
      if (merged.overLimit) messages.push(`A class holds up to ${CLASS_LIMITS.reports} students, so ${countLabel(merged.overLimit, 'report was', 'reports were')} left out.`);
    }
    setProblems(messages);
    status.textContent = accepted.length ? `The class has ${countLabel(reports.length, 'student', 'students')}.` : 'No report was added.';
    render();
  }

  find('class-files').addEventListener('change', async (event) => {
    const input = event.currentTarget;
    const files = Array.from(input.files);
    if (files.length) await addFiles(files);
    input.value = '';
  });
  find('class-sample').addEventListener('click', () => {
    reports = syntheticClassReports().map((text) => parseStudentReport(text, host.cases()).report);
    synthetic = true;
    projectorBlind = false;
    dialog.classList.remove('projector-blind');
    setProblems([]);
    status.textContent = `${reports.length} invented students loaded.`;
    render();
  });
  find('class-clear').addEventListener('click', () => {
    reports = [];
    synthetic = false;
    projectorBlind = false;
    summary = null;
    setProblems([]);
    status.textContent = 'Class cleared.';
    emptyClassResults();
    render();
    find('class-files').focus();
  });
  picker.addEventListener('change', () => {
    projectorBlind = false;
    render();
  });
  find('reteach-card-project').addEventListener('click', () => {
    projectorBlind = !projectorBlind;
    const available = classCases(host.cases(), reports);
    const chosen = available.find((caseData) => caseData.id === picker.value) || available[0];
    if (chosen) renderReteachCard(chosen);
  });
  find('reteach-card-copy').addEventListener('click', async () => {
    const available = classCases(host.cases(), reports);
    const chosen = available.find((caseData) => caseData.id === picker.value) || available[0];
    if (!chosen || !summary) return;
    const markdown = buildDiscussionPromptMarkdown(summary, chosen, { synthetic, blind: projectorBlind });
    if (!markdown) return;
    const button = find('reteach-card-copy');
    try {
      await navigator.clipboard.writeText(markdown);
      button.classList.add('copied');
      button.textContent = 'Copied';
      if (copiedTimer !== null) window.clearTimeout(copiedTimer);
      copiedTimer = window.setTimeout(() => {
        copiedTimer = null;
        button.classList.remove('copied');
        button.textContent = 'Copy discussion prompt';
      }, 2000);
      status.textContent = 'Discussion prompt copied to the clipboard.';
    } catch (_) {
      status.textContent = 'Clipboard unavailable. Select the printed sheet and copy from there.';
    }
  });
  const exportSummary = (kind) => {
    const now = new Date().toISOString();
    const name = classFileNames(summary, synthetic, now.slice(0, 10))[kind];
    if (kind === 'csv') host.download(buildClassCsv(summary, { synthetic }), 'text/csv;charset=utf-8', name);
    else host.download(buildClassMarkdown(summary, { synthetic, generatedAt: now }), 'text/markdown;charset=utf-8', name);
    status.textContent = `${name} downloaded.`;
  };
  find('class-csv').addEventListener('click', () => exportSummary('csv'));
  find('class-markdown').addEventListener('click', () => exportSummary('markdown'));
  find('class-print').addEventListener('click', () => {
    document.body.dataset.printDesk = 'class';
    window.print();
  });
  window.addEventListener('afterprint', () => {
    delete document.body.dataset.printDesk;
  });
  bindPanel(dialog, opener, render);
}
