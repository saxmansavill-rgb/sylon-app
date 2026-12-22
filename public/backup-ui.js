// Back up and restore in the desktop app, for "Just me" (docs/backup.md). The desktop process chooses the files
// and does the work; this page only asks and shows what came back.
import { button, element } from './record-sections.js';

const day = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' });
const time = new Intl.DateTimeFormat('en-ZA', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const count = (number, word, plural = word + 's') => number + ' ' + (number === 1 ? word : plural);
const moving = 'To move to a new computer, back up here, copy the file across, then restore it in Sylon on the new computer. This works between Mac and Windows.';

export function setupBackup() {
  const desktop = window.sylonBackup;
  if (!desktop) return;
  let status;
  let busy = false;

  const note = (text, className = 'form-note') => element('p', className, text);
  const actions = (...buttons) => { const row = element('div', 'editor-actions'); row.append(...buttons); return row; };
  const problem = note('', 'notice error');
  problem.setAttribute('role', 'alert');
  const fail = text => { problem.textContent = text; problem.hidden = !text; };

  const dialog = element('dialog');
  dialog.id = 'backup-dialog';
  dialog.setAttribute('aria-labelledby', 'backup-title');
  const heading = element('div', 'editor-header');
  const title = element('h2');
  title.id = 'backup-title';
  title.tabIndex = -1;
  const close = button('×', () => { if (!busy) dialog.close(); });
  close.className = 'sylon-btn button close';
  close.setAttribute('aria-label', 'Close');
  heading.append(title, close);
  const body = element('div', 'crm-form');
  dialog.append(heading, body);
  document.body.append(dialog);
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { body.replaceChildren(); void desktop.discard(); });

  function show(name, ...content) {
    fail('');
    title.textContent = name;
    body.replaceChildren(...content, problem);
    if (!dialog.open) {
      document.getElementById('appearance-dialog').close();
      dialog.showModal();
    }
  }

  // Runs one desktop step with the button showing that it is working. Returns nothing if it failed or was cancelled.
  async function run(control, work) {
    if (busy) return;
    const done = SylonUI.beginButton(control);
    if (!done) return;
    busy = true;
    fail('');
    try {
      const result = await work();
      if (result?.error) return fail(result.error);
      return result?.cancelled ? undefined : result;
    } catch { fail('That did not work. Try again.'); }
    finally { busy = false; done(); }
  }

  const passwordField = (label, complete) => {
    const wrap = element('label', 'field', label);
    const input = element('input');
    input.type = 'password';
    input.autocomplete = complete;
    input.maxLength = 200;
    wrap.append(input);
    return { wrap, input };
  };

  function backup() {
    const protect = element('input');
    protect.type = 'checkbox';
    protect.checked = true;
    const protectLabel = element('label', 'lead-checkbox');
    protectLabel.append(protect, document.createTextNode('Protect with a password (recommended)'));
    const first = passwordField('Password (at least 8 characters)', 'new-password');
    const second = passwordField('Password again', 'new-password');
    const secret = element('div', 'crm-form backup-secret');
    secret.append(first.wrap, second.wrap, note('If you forget this password, the backup cannot be opened. Nobody can recover it, Sylon included.'));
    const open = note('Without a password, anyone who has this file can read your records, including ID copies and FICA documents.', 'notice error');
    open.hidden = true;
    protect.addEventListener('change', () => { secret.hidden = !protect.checked; open.hidden = protect.checked; });
    const form = element('form', 'crm-form');
    const save = button('Choose where to save', null, true);
    save.type = 'submit';
    form.append(
      note('Saves your records, photos and documents in one file. Keep a copy away from this computer, such as on a memory stick.'),
      note('The file can hold ID copies and FICA documents, so keep it safe.'),
      protectLabel, secret, open, actions(save));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const password = protect.checked ? first.input.value : '';
      if (protect.checked && password.length < 8) { fail('Use a password of at least 8 characters.'); first.input.focus(); return; }
      if (protect.checked && password !== second.input.value) { fail('The two passwords are not the same.'); second.input.focus(); return; }
      const result = await run(save, () => desktop.create(password));
      if (result) saved(result);
    });
    show('Back up my records', form);
    first.input.focus();
  }

  function saved(result) {
    const inside = [count(result.contacts, 'contact'), count(result.listings, 'listing'), count(result.deals, 'deal'),
      count(result.photos, 'photo'), count(result.documents, 'document')].join(', ');
    show('Backup saved',
      note('Checked and saved as ' + result.name + '.', ''),
      note('It holds ' + inside + '. ' + (result.protected ? 'It opens only with your password.' : 'It has no password, so anyone who has it can read it.')),
      ...(result.missing ? [note(count(result.missing, 'photo or document', 'photos or documents') + ' could not be found on this computer and are not in it.', 'notice error')] : []),
      note(moving),
      actions(button('Show in folder', () => void desktop.show()), button('Done', () => dialog.close(), true)));
    title.focus();
    void refresh();
  }

  function restore() {
    const choose = button('Choose backup file', async () => {
      const result = await run(choose, () => desktop.choose());
      if (result?.needsPassword) askPassword(result.name);
      else if (result) contents(result);
    }, true);
    show('Restore from a backup',
      note('Pick a backup file. You will see what is in it before anything changes.', ''),
      note(moving), actions(choose));
    choose.focus();
  }

  function askPassword(name) {
    const password = passwordField('Password for this backup', 'current-password');
    const openIt = button('Open backup', null, true);
    openIt.type = 'submit';
    const form = element('form', 'crm-form');
    form.append(note(name + ' is protected with a password.', ''), password.wrap, actions(openIt));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const result = await run(openIt, () => desktop.open(password.input.value));
      if (result) contents(result);
      else password.input.select();
    });
    show('Restore from a backup', form);
    password.input.focus();
  }

  function contents({ summary }, undo = false) {
    const made = new Date(summary.created);
    const list = element('dl', 'backup-contents');
    for (const [term, value] of [
      [undo ? 'Replaced on' : 'Backed up', day.format(made) + ' at ' + time.format(made)],
      ...(summary.app ? [['Sylon version', summary.app]] : []),
      ['Contacts', summary.contacts], ['Listings', summary.listings], ['Deals', summary.deals], ['Enquiries', summary.enquiries]
    ]) list.append(element('dt', '', term), element('dd', '', String(value)));
    const replace = button(undo ? 'Put these records back' : 'Replace my records', async () => {
      const result = await run(replace, () => desktop.restore());
      if (!result) return;
      try { sessionStorage.clear(); } catch {}
      location.reload();
    }, true);
    show(undo ? 'Undo the last restore' : 'Restore from a backup', list,
      note('This replaces the records on this computer. The records here now are kept in a dated folder, so you can undo it.', 'notice error'),
      actions(button('Cancel', () => dialog.close()), replace));
    title.focus();
  }

  // ---- Preferences ----
  const section = element('div', 'desktop-preference-content backup-preference');
  const last = note('');
  const undo = button('Undo the last restore', async () => {
    fail('');
    const result = await run(undo, () => desktop.undoOpen());
    if (result) contents(result, true);
    else if (!problem.hidden) {
      const text = problem.textContent;
      show('Undo the last restore');
      fail(text);
    }
  });
  const kept = button('Show earlier records', () => void desktop.show('previous'));
  const buttons = element('div', 'backup-buttons');
  buttons.append(button('Back up my records', backup), button('Restore from a backup', restore), undo, kept);
  section.append(element('h3', '', 'Backup'), last, note('Your records are kept only on this computer. If it is lost or breaks, a backup is how you get them back.'), buttons);
  section.hidden = true;
  document.getElementById('desktop-preferences').prepend(section);

  // ---- The reminder: one quiet line on Overview and in Reminders ----
  function reminderLine(id, before) {
    const line = element('p', 'feature-status backup-reminder');
    line.id = id;
    line.hidden = true;
    const text = element('span');
    const now = button('Back up now', backup);
    const later = button('Remind me next week', async () => {
      await desktop.snooze();
      await refresh();
      before.closest('[data-view]').querySelector('h1').focus();
    });
    line.append(text, now, later);
    before.before(line);
    return { line, text };
  }
  const lines = [
    reminderLine('backup-reminder', document.getElementById('overview-reminders')),
    reminderLine('backup-reminder-list', document.getElementById('reminder-summary').closest('.panel'))
  ];

  async function refresh() {
    status = await desktop.status().catch(() => undefined);
    const available = status?.available === true;
    section.hidden = !available;
    const when = available && status.lastBackupAt ? day.format(new Date(status.lastBackupAt)) : '';
    last.textContent = when ? 'Last backup: ' + when + '.' : 'You have not backed up yet.';
    undo.hidden = kept.hidden = !status?.previous;
    for (const { line, text } of lines) {
      line.hidden = !(available && status.due);
      text.textContent = when ? 'Your last backup was on ' + when + '.' : 'Your records have not been backed up.';
    }
    if (status?.notice) SylonUI.toast(status.notice.undo ? 'Your earlier records are back.' : 'Backup restored. Preferences can undo this.');
  }

  desktop.onAsk(what => {
    for (const open of document.querySelectorAll('dialog[open]')) if (open !== dialog) open.close();
    if (!busy) (what === 'restore' ? restore : backup)();
  });
  document.getElementById('appearance-dialog').addEventListener('toggle', event => { if (event.newState === 'open') void refresh(); });
  addEventListener('hashchange', () => { if (status?.due || ['#overview', '#reminders', ''].includes(location.hash)) void refresh(); });
  void refresh();
}
