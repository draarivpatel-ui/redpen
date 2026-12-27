// Builds one element. Text always goes in through textContent, so authored or imported strings can
// never become markup.
export function buildNode(tag, { text = null, className = '', ...attributes } = {}, children = []) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  for (const [name, value] of Object.entries(attributes)) {
    if (value === true) node.setAttribute(name, '');
    else if (value !== false && value !== null) node.setAttribute(name, String(value));
  }
  node.append(...children.filter(Boolean));
  return node;
}

export function buildAction(text, onClick, className = 'secondary-action', attributes = {}) {
  const button = buildNode('button', { type: 'button', className: `button ${className}`, text, ...attributes });
  button.addEventListener('click', onClick);
  return button;
}

// A native modal dialog keeps focus inside, closes on Escape, and hands focus back to its opener.
export function bindPanel(dialog, opener, onOpen) {
  opener.addEventListener('click', () => {
    onOpen();
    // Some browsers do not focus a clicked button, and the dialog returns focus to whatever had it.
    opener.focus({ preventScroll: true });
    dialog.showModal();
    dialog.scrollTop = 0;
  });
  for (const button of dialog.querySelectorAll('[data-close-panel]')) {
    button.addEventListener('click', () => dialog.close());
  }
}

// Keeps a short bracket or a short assignment such as x = 2 on one line. Only spaces change.
export function keepMathTogether(text) {
  return text
    .replace(/\([^()]{1,14}\)/g, (group) => group.replace(/ /g, '\u00a0'))
    .replace(/(^|[\s(])([A-Za-z]) = (-?[\d.]+)/g, '$1$2\u00a0=\u00a0$3');
}
