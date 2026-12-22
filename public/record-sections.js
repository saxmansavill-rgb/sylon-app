// A home for features on the page (docs/features.md): collapsible sections on record sheets, whole pages, checks
// before a record is saved, and the small pieces they share. Feature scripts are listed in feature-list.js.
import { setupRecordSheet } from './record-sheet.js';

export const sectionTypes = ['contact', 'listing', 'deal', 'appointment', 'member', 'agency'];
const sections = new Map(sectionTypes.map(type => [type, []]));
const pageList = [];
const saveChecks = new Map();
const listeners = new Set();
let app = { api: undefined, session: () => undefined, changed: async () => {}, openSettings: () => {} };
const order = (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title);
const announce = () => listeners.forEach(listener => listener());
export const onRegister = listener => { listeners.add(listener); };

export function registerSection(type, section) {
  const rows = sections.get(type);
  if (!rows || !section?.id || !section.title || typeof section.render !== 'function') throw new Error('A section needs a record type, id, title and render.');
  if (rows.some(row => row.id === section.id)) throw new Error('Two sections are called ' + section.id + '.');
  rows.push(section);
  rows.sort(order);
  announce();
}

export function registerPage(page) {
  if (!page?.name || !/^[a-z][a-z-]+$/.test(page.name) || !page.title || typeof page.render !== 'function') throw new Error('A page needs a name, title and render.');
  if (pageList.some(row => row.name === page.name)) throw new Error('Two pages are called ' + page.name + '.');
  pageList.push(page);
  pageList.sort(order);
  announce();
}
export const registeredPages = () => pageList;

export function registerSaveCheck(type, check) {
  saveChecks.set(type, [...(saveChecks.get(type) ?? []), check]);
}
// Null when nothing is registered, so a save with no features does not wait on anything. Otherwise resolves false to
// keep editing, or the steps to run with the saved record.
export function saveCheck(type, detail) {
  const checks = saveChecks.get(type);
  if (!checks?.length) return null;
  return (async () => {
    const after = [];
    for (const check of checks) {
      const result = await check(detail, context(type, detail.row));
      if (result === false) return false;
      if (typeof result === 'function') after.push(result);
    }
    return after;
  })();
}

export function configureSections(values) {
  app = { ...app, ...values };
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

// What every section, page and check is given.
export function context(type, record, extra) {
  return {
    type, record, extra,
    api: (...args) => app.api(...args),
    session: app.session(),
    can: (action, atLeast) => SylonUI.can(app.session(), action, atLeast),
    today,
    // Call after saving: the workspace, Overview count and lists catch up.
    changed: () => app.changed(),
    refresh: async () => {}
  };
}

// ---- Shared pieces ----

export function element(tag, className = '', text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}

export function button(text, action, primary = false) {
  const result = element('button', 'sylon-btn button ' + (primary ? 'primary' : 'secondary'), text);
  result.type = 'button';
  if (action) result.addEventListener('click', action);
  return result;
}

export function field(label, control) {
  const result = element('label', 'field', label);
  result.append(control);
  return result;
}

const dayFormat = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const formatDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') ? dayFormat.format(new Date(value + 'T00:00:00Z')) : '';
export function dayDistance(value) {
  if (!formatDay(value)) return '';
  const days = Math.round((Date.parse(value) - Date.parse(today())) / 86_400_000);
  if (!days) return 'today';
  const count = Math.abs(days) === 1 ? '1 day' : Math.abs(days) + ' days';
  return days > 0 ? 'in ' + count : count + ' ago';
}

// A labelled date field that says how far away the date is (not for the ends of a period). `row.input` is the control.
export function dateRow(label, { name = '', value = '', required = false, distance = true, onChange } = {}) {
  const input = element('input');
  input.type = 'date';
  input.name = name;
  input.value = value ?? '';
  input.required = required;
  input.min = '2000-01-01';
  input.max = '2099-12-31';
  const hint = element('span', 'field-hint');
  const row = element('div', 'feature-date');
  const show = () => { hint.textContent = distance ? dayDistance(input.value) : ''; };
  input.addEventListener('change', () => { show(); onChange?.(input.value); });
  show();
  row.append(field(label, input), hint);
  row.input = input;
  return row;
}

// One line saying how something stands. tone: '', 'warn' or 'done'.
export function statusLine(text, tone = '') {
  const line = element('p', 'feature-status', text);
  if (tone) line.dataset.tone = tone;
  return line;
}

// A save button with the app's busy state and, when `save` returns `undo`, an Undo in the toast.
// save() resolves to { message, undo } or nothing; a thrown error is shown under the button.
export function saveButton({ label = 'Save', save, primary = true }) {
  const wrapper = element('div', 'feature-save');
  const error = element('p', 'notice error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const control = button(label, async () => {
    const done = SylonUI.beginButton(control);
    if (!done) return;
    error.hidden = true;
    try {
      const result = (await save()) ?? {};
      done(result.message ?? 'Saved.');
      if (result.undo) {
        SylonUI.toast(result.message ?? 'Saved.', { action: { label: 'Undo', onClick: async () => {
          try { await result.undo(); SylonUI.toast('Change undone.'); }
          catch (problem) { SylonUI.toast(problem.message); }
        } } });
      }
    } catch (problem) {
      done();
      error.textContent = problem.message;
      error.hidden = false;
    }
  }, primary);
  wrapper.append(control, error);
  wrapper.control = control;
  return wrapper;
}

// A section of folds drawn again after a save keeps the open ones open. Folds are told apart by data-fold.
export function redraw(root, parts) {
  const open = new Set([...root.querySelectorAll('details[open][data-fold]')].map(node => node.dataset.fold));
  root.replaceChildren(...parts);
  for (const node of root.querySelectorAll('details[data-fold]')) node.open = open.has(node.dataset.fold);
}
// The pressed button is gone once redrawn, so the one in its place shows that it saved.
export function showSaved(control, message) {
  if (control) SylonUI.beginButton(control)?.(message);
}

// A question with named answers. Resolves to the index of the answer, or null when closed.
export function choose(message, answers) {
  return new Promise(resolve => {
    const dialog = element('dialog', 'feature-choice');
    const text = element('p', '', message);
    text.id = 'feature-choice-text';
    dialog.setAttribute('aria-labelledby', text.id);
    const actions = element('div', 'editor-actions');
    let chosen = null;
    actions.append(...answers.map((label, index) => button(label, () => { chosen = index; dialog.close(); }, index === 0)));
    dialog.append(text, actions);
    dialog.addEventListener('close', () => { dialog.remove(); resolve(chosen); });
    document.body.append(dialog);
    dialog.showModal();
  });
}

// Prints one built page on its own (an inspection pack, a statement), from anywhere in the app.
export function printDocument(content) {
  const root = element('div');
  root.id = 'print-root';
  root.append(content);
  document.body.append(root);
  document.body.classList.add('printing');
  const clear = () => { document.body.classList.remove('printing'); root.remove(); };
  window.addEventListener('afterprint', clear, { once: true });
  window.print();
}

// From where an agency setting is used to where it is changed. It opens over the current sheet, so nothing typed
// there is lost, and `closed` can redraw what depended on the setting.
export function settingsLink(section, text, closed) {
  const link = button(text, () => app.openSettings(section, closed));
  link.classList.add('feature-settings-link');
  return link;
}

// "Do not contact" and the like, to show before starting a message. Hidden when there is nothing to say.
export function flagLine(ctx, contactId) {
  const line = statusLine('', 'warn');
  line.hidden = true;
  if (contactId) void ctx.api('contact-flags?ids=' + encodeURIComponent(contactId)).then(({ flags }) => {
    line.textContent = (flags[contactId] ?? []).map(flag => flag.label).join(' · ');
    line.hidden = !line.textContent;
  }).catch(() => {});
  return line;
}

const sizeText = bytes => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';
const timeFormat = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const verbs = { added: 'Added', opened: 'Opened', removed: 'Removed', moved: 'Moved with a merged contact' };
const read = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1]);
  reader.onerror = () => reject(new Error('Could not read the file.'));
  reader.readAsDataURL(file);
});

// The files of one purpose on a record, with upload, remove and the record of who opened them.
export function attachmentList(ctx, { purpose, label = 'Attach a file', recordType = ctx.type, recordId = ctx.record.id, onChange } = {}) {
  const root = element('div', 'feature-files');
  const list = element('ul', 'records');
  const status = element('p', 'form-note', 'Loading files…');
  status.setAttribute('role', 'status');
  const input = element('input');
  input.type = 'file';
  input.accept = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png';
  input.hidden = true;
  const add = button(label, () => input.click());
  add.hidden = true;
  const audit = element('details', 'workspace-disclosure');
  const space = statusLine('', 'warn');
  space.hidden = true;
  const path = 'attachments/' + recordType + '/' + encodeURIComponent(recordId);
  let attempt;

  async function load() {
    try {
      const data = await ctx.api(path + '?purpose=' + encodeURIComponent(purpose));
      add.hidden = !data.canAdd;
      space.textContent = data.warning ?? '';
      space.hidden = !data.warning;
      list.replaceChildren(...data.items.map(item => {
        const row = element('li', 'feature-file');
        const link = element('a', '', item.name);
        link.href = '/api/attachments/' + item.id;
        link.addEventListener('click', () => setTimeout(load, 1500));
        const main = element('div', 'record-main');
        main.append(link, element('span', 'record-detail', [sizeText(item.size), item.addedByName, timeFormat.format(new Date(item.addedAt))].join(' · ')));
        row.append(main);
        if (data.canAdd) {
          const remove = button('Remove', async () => {
            if (!confirm('Remove ' + item.name + '? This cannot be undone.')) return;
            try {
              await ctx.api('attachments/' + item.id, { method: 'DELETE' });
              await load();
              onChange?.();
            } catch (problem) { status.textContent = problem.message; status.hidden = false; }
          });
          remove.setAttribute('aria-label', 'Remove ' + item.name);
          row.append(remove);
        }
        return row;
      }));
      audit.hidden = !data.history.length;
      audit.replaceChildren(element('summary', '', 'File activity'), ...data.history.map(entry =>
        element('p', 'form-note', [verbs[entry.action] ?? entry.action, entry.byName, timeFormat.format(new Date(entry.at))].join(' · '))));
      status.textContent = 'No files yet.';
      status.hidden = Boolean(data.items.length);
    } catch (problem) { status.textContent = problem.message; status.hidden = false; }
  }

  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    input.value = '';
    status.hidden = false;
    if (file.size > 5 * 1024 * 1024) { status.textContent = 'Choose a PDF, JPEG or PNG up to 5 MB.'; return; }
    const done = SylonUI.beginButton(add);
    if (!done) return;
    status.textContent = 'Uploading…';
    try {
      const content = await read(file);
      const signature = file.name + ':' + content;
      if (attempt?.signature !== signature) attempt = { signature, key: crypto.randomUUID() };
      await ctx.api(path, { method: 'POST', key: attempt.key, data: { purpose, name: file.name, content } });
      attempt = undefined;
      done('File added.');
      await load();
      onChange?.();
    } catch (problem) { done(); status.textContent = problem.message; }
  });
  audit.hidden = true;
  root.append(status, list, add, input, space, audit);
  void load();
  return root;
}

// ---- Sections on a sheet ----

const keeping = new WeakSet();
const headingOf = node => {
  const summary = node.closest('details')?.querySelector(':scope > summary');
  // The title only: the note beside it (a count, a date) changes with what was just saved.
  return (summary?.querySelector('.record-title') ?? summary?.firstChild)?.textContent ?? '';
};
const nameOf = node => node.getAttribute('aria-label') || node.labels?.[0]?.firstChild?.textContent || node.textContent || node.name;
// A section redraws itself after a save. The control that had focus is gone by then, so someone using the keyboard
// would be back at the start of the sheet. This puts focus on its replacement, or on the heading it is folded under.
export function keepFocus(root) {
  if (keeping.has(root)) return;
  keeping.add(root);
  let last;
  const same = (scope, mark) => [...scope.querySelectorAll(mark.tag)].filter(node => nameOf(node) === mark.name && headingOf(node) === mark.heading);
  root.addEventListener('focusin', ({ target }) => {
    const mark = { node: target, scope: target.closest('[data-section]') ?? root, tag: target.tagName, name: nameOf(target), heading: headingOf(target) };
    mark.index = same(mark.scope, mark).indexOf(target);
    last = mark;
  });
  new MutationObserver(() => {
    if (!last || last.node.isConnected || !last.scope.isConnected || last.scope.querySelector('.feature-loading')) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.tagName !== 'DIALOG') return;
    const found = same(last.scope, last)[last.index];
    let next = found ?? [...last.scope.querySelectorAll('summary')].find(node => headingOf(node) === last.heading) ?? last.scope.querySelector('summary');
    for (let fold = next?.parentElement.closest('details:not([open])'); fold; fold = fold.parentElement.closest('details:not([open])')) {
      if (next !== fold.querySelector(':scope > summary')) next = fold.querySelector(':scope > summary');
    }
    last = undefined;
    next?.focus({ preventScroll: true });
  }).observe(root, { childList: true, subtree: true });
}

export function clearSections(container) {
  container.replaceChildren();
  container.hidden = true;
}

const shown = (type, ctx) => sections.get(type).filter(section => !section.visible || section.visible(ctx.record, ctx));
export const hasSections = (type, record) => shown(type, context(type, record)).length > 0;

// Fills a sheet's container. With nothing registered it stays empty and hidden, so the sheet looks as it always has.
export function mountSections(container, type, record, extra) {
  clearSections(container);
  keepFocus(container);
  const ctx = context(type, record, extra);
  const rows = shown(type, ctx);
  for (const section of rows) {
    const details = element('details', 'workspace-disclosure feature-section');
    details.dataset.section = section.id;
    const summary = element('summary', '', section.title);
    const note = section.summary?.(record, ctx);
    if (note) summary.append(note instanceof Node ? note : element('span', 'feature-summary', note));
    const body = element('div', 'feature-section-body');
    let loaded = false;
    const own = { ...ctx, refresh: () => render() };
    async function render() {
      loaded = true;
      const target = element('div', 'feature-section-body');
      body.replaceChildren(element('p', 'form-note feature-loading', 'Loading…'));
      try {
        await section.render(target, record, own);
        body.replaceChildren(...target.childNodes);
      } catch (problem) {
        const message = element('p', 'notice error', problem.message);
        body.replaceChildren(message, button('Try again', render));
      }
    }
    details.addEventListener('toggle', () => { if (details.open && !loaded) void render(); });
    details.append(summary, body);
    container.append(details);
  }
  container.hidden = !rows.length;
}

// ---- The member sheet (also where someone working alone keeps their own and the agency's details) ----

export function setupMemberSheet({ dialog, menuItem, self }) {
  const sheet = setupRecordSheet({ dialog, route: '#member', label: 'Member', canClose: () => true });
  const own = dialog.querySelector('[data-sections="member"]');
  const agency = dialog.querySelector('[data-sections="agency"]');
  const heading = name => dialog.querySelector('[data-heading="' + name + '"]');
  // Outside an agency (this computer, or a personal workspace) the agency's settings are yours, and are kept here.
  const solo = () => app.session()?.mode !== 'pilot' || app.session()?.workspace?.kind === 'personal';
  const me = () => ({ ...self(), self: true });
  const headings = () => { heading('member').hidden = heading('agency').hidden = own.hidden || agency.hidden; };

  function open(member) {
    const record = member.id === me().id ? { ...member, self: true } : member;
    sheet.create(record.self ? 'My details' : record.name);
    mountSections(own, 'member', record);
    if (solo()) mountSections(agency, 'agency', { id: 'agency' });
    else clearSections(agency);
    headings();
  }
  // One of the agency's settings on its own, opened from where it is used.
  function openSetting(section, closed) {
    sheet.create('Agency settings');
    clearSections(own);
    mountSections(agency, 'agency', { id: 'agency' });
    for (const row of agency.children) row.hidden = row.dataset.section !== section;
    const details = agency.querySelector('[data-section="' + section + '"]');
    if (details) details.open = true;
    headings();
    if (closed) dialog.addEventListener('close', closed, { once: true });
  }
  const update = () => { menuItem.hidden = !(hasSections('member', me()) || (solo() && hasSections('agency', { id: 'agency' }))); };
  menuItem.addEventListener('click', () => open(me()));
  window.addEventListener('hashchange', () => sheet.close({ restore: false }));
  onRegister(update);
  return { open, openSetting, update };
}
