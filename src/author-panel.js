import { ERROR_TYPES } from './taxonomy.js';
import { buildAction, buildNode, bindPanel } from './panel-dom.js';
import { CUSTOM_CASE_LIMITS, CUSTOM_CASE_SCHEMA, EXAMPLE_CUSTOM_CASE, caseFileName, encodeCaseHash, parseCaseFile, serializeCaseFile, validateCustomCase } from './custom-cases.js';

// The Author a case dialog. The host owns storage, the worksheet, and downloads.
//   host.entries()             saved cases, newest last
//   host.save(value, origin)   returns { id, saved }
//   host.remove(id), host.open(id), host.download(content, type, name)
//   host.shareBase()           page address without a hash, or null when a link would not travel
export function createAuthorPanel(dialog, opener, host) {
  const find = (id) => dialog.querySelector(`#${id}`);
  const form = find('author-form');
  const stepList = find('author-steps');
  const status = find('author-status');
  const errorList = find('author-errors');
  const savedList = find('author-saved');
  const addStepButton = find('author-add-step');
  const fields = { title: find('author-title'), subject: find('author-subject'), prompt: find('author-prompt') };
  const { minSteps, maxSteps } = CUSTOM_CASE_LIMITS;
  let stepSerial = 0;
  let confirmingDelete = null;
  let linkShownFor = null;
  let stepCards = [];

  const labelled = (label, control) => [buildNode('label', { for: control.id, text: label }), control];

  function typeSelect(id, emptyLabel) {
    return buildNode('select', { id }, [
      buildNode('option', { value: '', text: emptyLabel }),
      ...ERROR_TYPES.map((type) => buildNode('option', { value: type.id, text: type.shortName }))
    ]);
  }

  function createStepCard() {
    stepSerial += 1;
    const id = `author-step-${stepSerial}`;
    const legend = buildNode('legend');
    const text = buildNode('textarea', { id: `${id}-text`, rows: 2, maxlength: CUSTOM_CASE_LIMITS.stepText });
    const textLabel = buildNode('label', { for: text.id });
    const faulty = buildNode('input', { id: `${id}-faulty`, type: 'checkbox' });
    const type = typeSelect(`${id}-type`, 'Choose a type');
    const acceptedType = typeSelect(`${id}-accepted`, 'None');
    const repair = buildNode('textarea', { id: `${id}-repair`, rows: 2, maxlength: CUSTOM_CASE_LIMITS.repair });
    const terms = buildNode('input', { id: `${id}-terms`, type: 'text', autocomplete: 'off' });
    const faultFields = buildNode('div', { className: 'author-fault', hidden: true }, [
      buildNode('div', { className: 'author-field' }, labelled('Error type', type)),
      buildNode('div', { className: 'author-field' }, labelled('Also accept (optional)', acceptedType)),
      buildNode('div', { className: 'author-field author-wide' }, labelled('Reference repair', repair)),
      buildNode('div', { className: 'author-field author-wide' }, labelled('Rubric terms, separated by commas (optional)', terms))
    ]);
    faulty.addEventListener('change', () => {
      faultFields.hidden = !faulty.checked;
    });
    const remove = buildAction('Remove step', () => {
      const index = stepCards.indexOf(card);
      stepCards.splice(index, 1);
      card.node.remove();
      refreshSteps();
      stepCards[Math.min(index, stepCards.length - 1)].text.focus();
    });
    const node = buildNode('fieldset', { className: 'author-step' }, [
      legend,
      buildNode('div', { className: 'author-field' }, [textLabel, text]),
      buildNode('div', { className: 'author-step-row' }, [
        buildNode('label', { className: 'author-check', for: faulty.id }, [faulty, buildNode('span', { text: 'This step has an error' })]),
        remove
      ]),
      faultFields
    ]);
    const card = { node, legend, textLabel, text, faulty, faultFields, type, acceptedType, repair, terms, remove };
    return card;
  }

  function refreshSteps() {
    stepCards.forEach((card, index) => {
      card.legend.textContent = `Step ${index + 1}`;
      card.textLabel.textContent = `What step ${index + 1} says`;
      card.remove.textContent = `Remove step ${index + 1}`;
      card.remove.disabled = stepCards.length <= minSteps;
    });
    addStepButton.disabled = stepCards.length >= maxSteps;
  }

  function addStep() {
    const card = createStepCard();
    stepCards.push(card);
    stepList.append(card.node);
    refreshSteps();
    return card;
  }

  function fillForm(value) {
    clearErrors();
    stepCards = [];
    stepList.replaceChildren();
    for (const name of Object.keys(fields)) fields[name].value = value ? value[name] : '';
    const steps = value ? value.steps : Array.from({ length: minSteps }, () => ({ text: '', fault: null }));
    for (const step of steps) {
      const card = addStep();
      card.text.value = step.text;
      if (!step.fault) continue;
      card.faulty.checked = true;
      card.faultFields.hidden = false;
      card.type.value = step.fault.type;
      card.acceptedType.value = step.fault.acceptedType || '';
      card.repair.value = step.fault.repair;
      card.terms.value = step.fault.terms.join(', ');
    }
  }

  function readForm() {
    return {
      schema: CUSTOM_CASE_SCHEMA,
      title: fields.title.value,
      subject: fields.subject.value,
      prompt: fields.prompt.value,
      steps: stepCards.map((card) => ({
        text: card.text.value,
        fault: card.faulty.checked
          ? { type: card.type.value, acceptedType: card.acceptedType.value || null, repair: card.repair.value, terms: card.terms.value.split(',') }
          : null
      }))
    };
  }

  const formIsBlank = () => !Object.values(fields).some((field) => field.value.trim())
    && stepCards.every((card) => !card.text.value.trim() && !card.repair.value.trim() && !card.terms.value.trim() && !card.faulty.checked);

  // Turns an error path such as steps.2.fault.repair into the control a teacher has to fix.
  function controlFor(path) {
    if (fields[path]) return fields[path];
    const match = /^steps\.(\d+)(?:\.(?:fault\.)?(\w+))?$/.exec(path);
    if (match) return stepCards[Number(match[1])]?.[match[2] || 'text'] || null;
    return path === 'steps' ? stepCards[0].faulty : null;
  }

  function clearErrors() {
    errorList.replaceChildren();
    for (const control of form.querySelectorAll('[aria-invalid]')) {
      control.removeAttribute('aria-invalid');
      control.removeAttribute('aria-describedby');
    }
  }

  function showErrors(errors) {
    clearErrors();
    let first = null;
    errors.forEach((error, index) => {
      const item = buildNode('li', { id: `author-error-${index + 1}`, text: error.message });
      errorList.append(item);
      const control = controlFor(error.path);
      if (!control) return;
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute('aria-describedby', item.id);
      first = first || control;
    });
    if (first) first.focus();
  }

  function say(message) {
    status.textContent = message;
  }

  function keep(value, origin) {
    const { id, saved } = host.save(value, origin);
    confirmingDelete = null;
    linkShownFor = null;
    renderSaved();
    say(saved
      ? `Saved ${value.title}. It is in the case list now.`
      : `${value.title} is ready, but this browser could not store it. It lasts until this tab closes, so download the case file.`);
    const row = savedList.querySelector(`[data-case-id="${id}"] button`);
    if (row) row.focus();
  }

  async function showLink(entry, field) {
    field.select();
    try {
      await navigator.clipboard.writeText(field.value);
      say(`Link for ${entry.value.title} copied.`);
    } catch (_) {
      say('Copy the selected link.');
    }
  }

  function renderSaved() {
    const entries = host.entries();
    savedList.replaceChildren();
    find('author-saved-section').hidden = entries.length === 0;
    for (const entry of entries) {
      const { id, value } = entry;
      const { title } = value;
      const name = (action) => ({ 'aria-label': `${action} ${title}` });
      const row = buildNode('li', { className: 'saved-case', 'data-case-id': id }, [
        buildNode('strong', { text: title }),
        buildNode('span', { className: 'saved-case-meta', text: `${value.subject} · ${value.steps.length} steps` })
      ]);
      if (confirmingDelete === id) {
        const cancel = buildAction('Keep case', () => {
          confirmingDelete = null;
          renderSaved();
          savedList.querySelector(`[data-case-id="${id}"] .danger-action`).focus();
        }, 'secondary-action', name('Keep'));
        row.append(
          buildNode('p', { text: 'Delete this case and every mark made in it on this browser?' }),
          buildNode('div', { className: 'form-actions' }, [
            cancel,
            buildAction('Delete case', () => {
              confirmingDelete = null;
              host.remove(id);
              renderSaved();
              say(`Deleted ${title}.`);
              fields.title.focus();
            }, 'danger-action', name('Delete'))
          ])
        );
        savedList.append(row);
        cancel.focus();
        continue;
      }
      const actions = buildNode('div', { className: 'form-actions' }, [
        buildAction('Open', () => {
          dialog.close();
          host.open(id);
        }, 'primary-action', name('Open')),
        buildAction('Copy link', () => {
          linkShownFor = id;
          renderSaved();
          const field = savedList.querySelector(`#share-link-${id}`);
          if (field) {
            showLink(entry, field);
            return;
          }
          savedList.querySelector(`[data-case-id="${id}"] [data-share]`).focus();
          say('No link is available for this case. Download the case file instead.');
        }, 'secondary-action', { ...name('Copy link for'), 'data-share': true }),
        buildAction('Download file', () => {
          host.download(serializeCaseFile(value), 'application/json;charset=utf-8', caseFileName(value));
          say(`${caseFileName(value)} downloaded.`);
        }, 'secondary-action', name('Download')),
        entry.origin === 'authored' && buildAction('Edit a copy', () => {
          if (!formIsBlank()) {
            say('Clear the form before editing another case, so nothing you typed is lost.');
            return;
          }
          fillForm(value);
          say(`Editing a copy of ${title}. Saving it adds a new case.`);
          fields.title.focus();
        }, 'secondary-action', name('Edit a copy of')),
        buildAction('Delete', () => {
          confirmingDelete = id;
          renderSaved();
        }, 'danger-action', name('Delete'))
      ]);
      row.append(actions);
      if (linkShownFor === id) {
        const base = host.shareBase();
        const hash = base && encodeCaseHash(value);
        if (hash) {
          const link = buildNode('input', { id: `share-link-${id}`, type: 'text', readonly: true, value: base + hash });
          row.append(
            buildNode('div', { className: 'author-field' }, labelled('Student link', link)),
            buildNode('p', { text: 'The link holds the whole case, including the answers in encoded form. A curious student could decode them.' })
          );
        } else {
          row.append(buildNode('p', {
            text: base
              ? 'This case is too long for a link. Download the case file and share that.'
              : 'Redpen is open from a file here, so a link would only work on this computer. Download the case file and share that.'
          }));
        }
      }
      savedList.append(row);
    }
  }

  addStepButton.addEventListener('click', () => addStep().text.focus());
  find('author-example').addEventListener('click', () => {
    if (!formIsBlank()) {
      say('Clear the form before loading the example, so nothing you typed is lost.');
      return;
    }
    fillForm(EXAMPLE_CUSTOM_CASE);
    say('Example loaded. Change anything, then save.');
    fields.title.focus();
  });
  find('author-clear').addEventListener('click', () => {
    fillForm(null);
    say('Form cleared.');
    fields.title.focus();
  });
  find('author-import').addEventListener('change', async (event) => {
    const input = event.currentTarget;
    const [file] = input.files;
    if (!file) return;
    const result = file.size > CUSTOM_CASE_LIMITS.fileBytes
      ? { ok: false, errors: [{ message: 'This file is too large to be a Redpen case.' }] }
      : parseCaseFile(await file.text().catch(() => ''));
    input.value = '';
    if (result.ok) keep(result.value, 'shared');
    else say(`The case was not imported. ${result.errors[0].message}`);
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const result = validateCustomCase(readForm());
    if (!result.ok) {
      showErrors(result.errors);
      say('');
      return;
    }
    fillForm(null);
    keep(result.value, 'authored');
  });

  fillForm(null);
  bindPanel(dialog, opener, () => {
    confirmingDelete = null;
    linkShownFor = null;
    say('');
    renderSaved();
  });
  return Object.freeze({ refresh: () => { if (dialog.open) renderSaved(); } });
}
