// Marketing permission on a contact, and the do-not-contact list for managers (src/marketing.mjs).
import { registerSection, registerPage, element, button, field, dateRow, statusLine, saveButton, flagLine, formatDay } from './record-sections.js';

if (!document.querySelector('link[href="/people.css"]')) {
  const style = element('link');
  style.rel = 'stylesheet';
  style.href = '/people.css';
  document.head.append(style);
}

const statuses = [['not-asked', 'Not asked'], ['agreed', 'Agreed'], ['declined', 'Declined']];
const ways = [['', 'Not recorded'], ['form', 'Form'], ['whatsapp', 'WhatsApp'], ['in-person', 'In person'], ['phone', 'Phone'], ['other', 'Other']];
const words = list => Object.fromEntries(list);
const choice = (options, value) => {
  const select = element('select');
  select.append(...options.map(([key, text]) => new Option(text, key)));
  select.value = value;
  return select;
};
const time = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'Africa/Johannesburg' });
const count = (total, one, many = one + 's') => total.toLocaleString('en-ZA') + ' ' + (total === 1 ? one : many);

registerSection('contact', {
  id: 'marketing',
  title: 'Marketing permission',
  order: 20,
  // "Do not contact" shows without opening the section.
  summary: (contact, ctx) => flagLine(ctx, contact.id),
  render(container, contact, ctx) {
    const path = 'features/marketing/contact/' + encodeURIComponent(contact.id);
    const root = element('div', 'feature-section-body');
    container.append(root);
    const flags = () => {
      const summary = root.closest('details')?.querySelector('summary');
      summary?.querySelector('.feature-status')?.replaceWith(flagLine(ctx, contact.id));
    };

    function draw(data) {
      const status = choice(statuses, data.status);
      const how = choice(ways, data.how);
      const date = dateRow('Date', { value: data.date || (data.status === 'not-asked' ? ctx.today() : '') });
      const note = element('textarea');
      note.rows = 2;
      note.maxLength = 500;
      note.value = data.note;
      const answered = element('div', 'feature-section-body');
      answered.append(field('How they said it', how), date);
      const show = () => { answered.hidden = status.value === 'not-asked'; };
      status.addEventListener('change', show);
      show();
      const values = () => ({ status: status.value, how: how.value, date: date.input.value, note: note.value });
      const put = async body => { const next = await ctx.api(path, { method: 'PUT', data: body }); await ctx.changed(); draw(next); flags(); };
      const save = saveButton({ async save() {
        const before = { status: data.status, how: data.how, date: data.date, note: data.note };
        await put(values());
        return { message: 'Permission recorded.', undo: () => put(before) };
      } });
      for (const control of [status, how, date.input, note]) control.disabled = !data.canEdit;
      save.hidden = !data.canEdit;

      const parts = [];
      if (data.listed.length) parts.push(statusLine('On the do-not-contact list: ' + data.listed.join(', ') + '. Automated drafts are stopped. You can still reply when they write to you.', 'warn'));
      parts.push(field('May we send them marketing?', status), answered, field('Note', note), save,
        element('p', 'form-note', 'Permission given on the website enquiry form covers replying to that enquiry only.'));
      if (data.canList && data.hasDetails) {
        const listed = data.listed.length > 0;
        const block = saveButton({ label: listed ? 'Take off the do-not-contact list' : 'Add to the do-not-contact list', primary: false, async save() {
          const apply = async action => { const next = await ctx.api(path + '/' + action, { method: 'POST', data: {} }); await ctx.changed(); draw(next); flags(); };
          await apply(listed ? 'unblock' : 'block');
          return { message: listed ? 'Taken off the list.' : 'Added to the list.', undo: () => apply(listed ? 'block' : 'unblock') };
        } });
        parts.push(block);
      }
      if (data.history.length) {
        const history = element('details', 'workspace-disclosure');
        const list = element('ul', 'people-history');
        list.append(...data.history.map(entry => element('li', '', [words(statuses)[entry.status], entry.how && words(ways)[entry.how],
          formatDay(entry.date), entry.note, 'recorded by ' + entry.byName + ' on ' + time.format(new Date(entry.at))].filter(Boolean).join(' · '))));
        history.append(element('summary', '', 'History'), list);
        parts.push(history);
      }
      root.replaceChildren(...parts);
    }
    return ctx.api(path).then(draw);
  }
});

function saveBlob(blob, filename) {
  const link = element('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const panel = (title, ...children) => {
  const section = element('section', 'panel people-panel');
  section.append(element('h2', '', title), ...children);
  return section;
};

registerPage({
  name: 'do-not-contact',
  title: 'Do not contact',
  icon: 'icon-followups',
  order: 60,
  visible: ctx => ctx.can('marketing.list'),
  async render(container, ctx) {
    const path = 'features/marketing/';
    let data = await ctx.api(path + 'list');
    const totals = element('p', 'feature-status');
    const history = element('ul', 'people-history');
    const lastCheck = element('p', 'feature-status');
    const post = (action, body) => ctx.api(path + action, { method: 'POST', data: body });

    function update(next) {
      data = next;
      totals.textContent = count(data.phones, 'phone number') + ' and ' + count(data.emails, 'email address', 'email addresses') + ' on the list.';
      lastCheck.textContent = data.lastCheck ? 'Last registry check: ' + formatDay(data.lastCheck) + '.' + (data.remind ? ' Next reminder: ' + formatDay(data.due) + '.' : '')
        : 'No registry check recorded yet.';
      history.replaceChildren(...data.log.map(entry => element('li', '', [time.format(new Date(entry.at)), entry.byName,
        count(entry.added ?? entry.removed ?? 0, 'entry', 'entries') + ' ' + (entry.action === 'removed' ? 'removed' : 'added'), entry.name].filter(Boolean).join(' · '))));
      history.parentElement?.toggleAttribute('hidden', !data.log.length);
    }

    // One number or address, to look up.
    const lookup = element('input');
    lookup.autocomplete = 'off';
    const answer = element('p', 'feature-status');
    answer.setAttribute('role', 'status');
    const find = saveButton({ label: 'Check', primary: false, async save() {
      const result = await post('check', { value: lookup.value });
      answer.textContent = result.value + (result.listed ? ' is on the list.' : ' is not on the list.');
      return { message: 'Checked.' };
    } });

    const typed = element('textarea');
    typed.placeholder = '082 123 4567\nname@example.com';
    const typedResult = element('p', 'feature-status');
    typedResult.setAttribute('role', 'status');
    const change = action => async () => {
      const values = typed.value;
      const result = await post(action, { values });
      update(result);
      typed.value = '';
      typedResult.textContent = (action === 'add' ? 'Added ' : 'Removed ') + count(result.changed, 'entry', 'entries') + '.' +
        (result.unreadable ? ' ' + count(result.unreadable, 'line') + ' could not be read.' : '');
      await ctx.changed();
      return { message: typedResult.textContent, undo: result.changed ? async () => { update(await post(action === 'add' ? 'remove' : 'add', { values })); } : undefined };
    };
    const typedActions = element('div', 'crm-actions');
    typedActions.append(saveButton({ label: 'Add to list', save: change('add') }), saveButton({ label: 'Remove from list', primary: false, save: change('remove') }));

    const file = element('input');
    file.type = 'file';
    file.accept = '.csv,text/csv,text/plain';
    const imported = element('p', 'feature-status');
    imported.setAttribute('role', 'status');
    file.addEventListener('change', async () => {
      const chosen = file.files[0];
      if (!chosen) return;
      file.disabled = true;
      try {
        if (chosen.size > 5 * 1024 * 1024) throw new Error('Choose a CSV file up to 5 MB (about 250,000 phone numbers). Split a bigger file and import the parts one at a time.');
        imported.textContent = 'Reading the file…';
        const result = await post('import', { name: chosen.name.slice(0, 120), csv: await chosen.text() });
        update(result);
        imported.textContent = count(result.rows, 'row') + ' read. ' + count(result.matched, 'row') + ' matched contacts in Sylon. ' +
          count(result.added, 'number or address', 'numbers and addresses') + ' added, ' + result.already.toLocaleString('en-ZA') + ' already on the list. ' +
          count(result.unreadable, 'row') + ' could not be read.';
        await ctx.changed();
      } catch (problem) { imported.textContent = problem.message; }
      file.value = '';
      file.disabled = false;
    });

    const checked = dateRow('Day of the check', { value: ctx.today() });
    const record = saveButton({ label: 'Record this check', async save() {
      const before = data.lastCheck;
      const put = async value => { update(await ctx.api(path + 'registry', { method: 'PUT', data: { lastCheck: value } })); remind.checked = data.remind; await ctx.changed(); };
      await put(checked.input.value);
      return { message: 'Check recorded.', undo: () => put(before) };
    } });
    const remind = element('input');
    remind.type = 'checkbox';
    remind.checked = data.remind;
    const remindLabel = element('label', 'check-field');
    remindLabel.append(remind, 'Remind a manager every month');
    remind.addEventListener('change', async () => {
      try { update(await ctx.api(path + 'registry', { method: 'PUT', data: { remind: remind.checked } })); await ctx.changed(); }
      catch (problem) { remind.checked = data.remind; SylonUI.toast(problem.message); }
    });

    const exportActions = saveButton({ label: 'Export contact numbers and emails (CSV)', primary: false, async save() {
      saveBlob(await ctx.api(path + 'registry-export', { download: true }), 'contacts-for-registry-check.csv');
      return { message: 'Exported.' };
    } });
    exportActions.hidden = !data.canExport;

    const log = element('details', 'workspace-disclosure');
    log.append(element('summary', '', 'Recent changes'), history);
    container.append(
      panel('Opt-out registry check', lastCheck,
        element('p', 'form-note', 'Export your numbers, check them against the national opt-out registry, then import the file of those that must not be contacted.'),
        exportActions, field('Import the result (CSV with a phone or email column)', file),
        element('p', 'form-note', 'Every number and address in the file is added to the list, so import only the ones that must not be contacted. Up to 5 MB.'),
        imported, checked, record, remindLabel),
      panel('Add or remove by hand', field('Phone numbers or email addresses, one per line', typed), typedActions, typedResult),
      panel('Is it on the list?', totals, field('Phone number or email address', lookup), find, answer, log),
      element('p', 'form-note', 'This list is your agency\'s own record. It stops automated drafts and warns before a message is started. Replies to people who write to you are not stopped.'));
    update(data);
  }
});
