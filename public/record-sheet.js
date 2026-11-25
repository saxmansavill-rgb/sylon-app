export function setupRecordSheet({ dialog, route, label, canClose }) {
  const title = dialog.querySelector('h2');
  const body = dialog.querySelector('.record-sheet-body');
  const loading = body.querySelector('.record-sheet-loading');
  const error = body.querySelector('.record-sheet-error');
  const content = body.querySelector('.record-sheet-content');
  let selection;
  let opener;
  let request = 0;

  function open(path, heading, waiting) {
    if (!dialog.open) opener = document.activeElement;
    selection = path;
    title.textContent = heading;
    content.hidden = waiting;
    loading.hidden = !waiting;
    error.hidden = true;
    body.scrollTop = 0;
    if (!dialog.open) dialog.showModal();
    title.focus({ preventScroll: true });
  }

  function isShowing(id) {
    return dialog.open && selection === route + '/' + id && location.hash === selection;
  }

  async function load(id, read, render, retry = false) {
    if (isShowing(id) && !retry) return;
    open(route + '/' + id, label, true);
    const loadRequest = ++request;
    try {
      const record = await read();
      if (loadRequest !== request || !isShowing(id)) return;
      render(record);
      loading.hidden = true;
      content.hidden = false;
    } catch (problem) {
      if (loadRequest !== request || !isShowing(id)) return;
      const message = document.createElement('p');
      message.textContent = problem.message;
      const again = document.createElement('button');
      again.textContent = 'Try again';
      again.type = 'button';
      again.className = 'sylon-btn button secondary';
      again.addEventListener('click', () => load(id, read, render, true));
      loading.hidden = true;
      error.replaceChildren(message, again);
      error.hidden = false;
    }
  }

  function close({ restore = true } = {}) {
    if (!dialog.open) return;
    const path = selection;
    const previous = opener;
    selection = opener = undefined;
    request++;
    if (path && location.hash === path) history.replaceState(history.state, '', route);
    dialog.close();
    if (!restore) return;
    const view = document.querySelector('[data-view]:not([hidden])');
    const row = path && view?.querySelector('a[href="' + CSS.escape(path) + '"]');
    const returned = previous instanceof HTMLElement && previous !== document.body && previous.getClientRects().length
      ? previous : undefined;
    const target = row ?? returned ?? view?.querySelector('h1');
    target?.focus({ preventScroll: true });
  }

  function dismiss() {
    if (canClose()) close();
  }
  dialog.querySelector('.editor-header button').addEventListener('click', dismiss);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismiss();
  });

  return {
    create(heading) {
      request++;
      open(undefined, heading, false);
    },
    load,
    close,
    isShowing,
    leave() { close({ restore: location.hash === route }); }
  };
}
