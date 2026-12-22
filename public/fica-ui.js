// The FICA file on a contact, and the page of files and inspection packs (src/fica.mjs). A record of what was checked.
import { registerSection, registerPage, element, button, field, dateRow, statusLine, saveButton, choose, printDocument, formatDay } from './record-sections.js';

const labels = { 'not-started': 'Not started', 'in-progress': 'In progress', checked: 'Checked' };
const typeNames = { person: 'Person', entity: 'Company or trust' };
const actions = { opened: 'Opened', pack: 'Put in an inspection pack', index: 'Listed in a CSV index' };
const time = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const at = value => time.format(new Date(value));
const choice = (options, value) => {
  const select = element('select');
  select.append(...options.map(([key, text]) => new Option(text, key)));
  select.value = value;
  return select;
};
const read = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1]);
  reader.onerror = () => reject(new Error('Could not read the file.'));
  reader.readAsDataURL(file);
});

// ---- The inspection pack ----

const table = (head, rows, className = '') => {
  const result = element('table', className);
  if (head.length) {
    const header = element('tr');
    header.append(...head.map(text => element('th', '', text)));
    result.append(header);
  }
  result.append(...rows.map(cells => {
    const row = element('tr');
    row.append(...cells.map(text => element('td', '', text)));
    return row;
  }));
  return result;
};

function packDocument(pack) {
  const root = element('div', 'fica-pack');
  const dates = pack.from || pack.to ? 'Files with something recorded ' + [pack.from && 'from ' + formatDay(pack.from), pack.to && 'to ' + formatDay(pack.to)].filter(Boolean).join(' ') + '. ' : '';
  root.append(element('h1', '', 'FICA inspection pack'), element('p', '', dates + 'Made ' + at(pack.madeAt) + ' by ' + pack.madeByName + '.'), element('p', '', pack.disclaimer));
  for (const file of pack.files) {
    const article = element('article');
    const facts = [
      ['Type', typeNames[file.type]], ['Agent', file.agentName],
      ['Status', labels[file.status] + (file.checked ? ' on ' + formatDay(file.checked.date) + ' by ' + file.checked.byName + (file.checked.outstanding ? ', with ' + file.checked.outstanding + ' not done' : '') : '')],
      ['Risk rating', [file.risk || 'Not rated', file.riskReason].filter(Boolean).join(': ')],
      ['Relationship ended', formatDay(file.ended) || 'Not recorded'], ['Keep until', formatDay(file.keepUntil) || 'Set when the relationship ends']
    ];
    article.append(element('h2', '', file.contactName), table([], facts),
      table(['Checked', 'Done', 'Date', 'By', 'Note', 'Attachments'], file.items.map(item => [item.label, item.done ? 'Yes' : 'No', formatDay(item.date), item.byName,
        item.note, item.files.map(row => row.name + ' (added ' + at(row.addedAt) + ' by ' + row.addedByName + ')').join('; ')]), 'items'));
    if (file.otherFiles.length) article.append(element('p', '', 'Other attachments: ' + file.otherFiles.map(row => row.name).join('; ')));
    if (file.history.length) article.append(element('h2', '', 'History'), table(['When', 'By', 'Change'], file.history.map(row => [at(row.at), row.byName, row.text])));
    root.append(article);
  }
  return root;
}

// Printing opens the computer's print window, which can also save a PDF. Where it cannot, the same pages can be saved
// as a web page and printed from any browser.
async function savePage(pack) {
  const style = await (await fetch('/people.css')).text();
  const title = 'FICA inspection pack';
  const html = '<!doctype html><meta charset="utf-8"><title>' + title + '</title><style>body{font-family:system-ui,sans-serif;margin:24px}' +
    style.slice(style.indexOf('/* The inspection pack')) + '</style>' + packDocument(pack).outerHTML;
  saveBlob(new Blob([html], { type: 'text/html' }), 'fica-inspection-pack.html');
}

function saveBlob(blob, filename) {
  const link = element('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

// The pack is fetched first, then offered to print or save: the print window needs its own tap.
function packControls(ctx, query, label) {
  const root = element('div', 'feature-section-body');
  const ready = element('div', 'crm-actions');
  ready.hidden = true;
  const prepare = saveButton({ label, primary: false, async save() {
    const pack = await ctx.api('features/fica/pack?' + query());
    ready.replaceChildren();
    ready.hidden = !pack.files.length;
    if (!pack.files.length) return { message: 'No files to include.' };
    ready.append(button('Print or save as PDF', () => printDocument(packDocument(pack)), true),
      button('Save as a web page', () => savePage(pack).catch(problem => SylonUI.toast(problem.message))));
    return { message: pack.files.length === 1 ? 'Pack ready.' : pack.files.length + ' files ready.' };
  } });
  root.append(prepare, ready);
  return root;
}

// ---- The file on a contact ----

registerSection('contact', {
  id: 'fica',
  title: 'FICA file',
  order: 30,
  // Someone who may only open their own contacts' files is not offered anyone else's.
  visible: (contact, ctx) => ctx.can('fica.view', 'team') || (ctx.can('fica.view') && contact.ownerId === ctx.session?.account?.id),
  async render(container, contact, ctx) {
    const path = 'features/fica/contact/' + encodeURIComponent(contact.id);
    const root = element('div', 'feature-section-body');
    const open = new Set();
    let data;
    container.append(root);
    try { data = await ctx.api(path); }
    catch (problem) {
      if (problem.status !== 403) throw problem;
      root.append(statusLine(problem.message));
      return;
    }

    const problem = element('p', 'notice error');
    problem.setAttribute('role', 'alert');
    async function send(route, method, body) {
      problem.hidden = true;
      try {
        const next = await ctx.api(path + route, { method, data: body });
        data = { ...next, canEdit: data.canEdit };
      } catch (error) {
        draw();
        problem.textContent = error.message;
        problem.hidden = false;
        return false;
      }
      draw();
      return true;
    }
    const item = body => send('/item', 'PUT', body);

    function files(row) {
      const list = element('ul', 'records');
      list.append(...row.files.map(file => {
        const entry = element('li', 'feature-file');
        const link = element('a', '', file.name);
        link.href = '/api/attachments/' + file.id;
        const main = element('div', 'record-main');
        main.append(link, element('span', 'record-detail', 'Added by ' + file.addedByName + ' · ' + at(file.addedAt)));
        entry.append(main);
        if (data.canEdit) {
          const remove = button('Remove', async () => {
            if (!confirm('Remove ' + file.name + '? This cannot be undone.')) return;
            try { await ctx.api('attachments/' + file.id, { method: 'DELETE' }); }
            catch (error) { if (!/not found/i.test(error.message)) { problem.textContent = error.message; problem.hidden = false; return; } }
            if (row.id) await item({ itemId: row.id, removeFile: file.id });
            else await send('', 'GET');
          });
          remove.setAttribute('aria-label', 'Remove ' + file.name);
          entry.append(remove);
        }
        return entry;
      }));
      return list;
    }

    function uploader(row) {
      const input = element('input');
      input.type = 'file';
      input.accept = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png';
      input.hidden = true;
      const add = button('Attach a file', () => input.click());
      add.setAttribute('aria-label', 'Attach a file to ' + row.label);
      input.addEventListener('change', async () => {
        const file = input.files[0];
        if (!file) return;
        input.value = '';
        const done = SylonUI.beginButton(add);
        if (!done) return;
        try {
          if (file.size > 5 * 1024 * 1024) throw new Error('Choose a PDF, JPEG or PNG up to 5 MB.');
          const { attachment, warning } = await ctx.api('attachments/contact/' + encodeURIComponent(contact.id), { method: 'POST', key: crypto.randomUUID(),
            data: { purpose: 'fica', name: file.name, content: await read(file) } });
          done('File added.');
          if (warning) SylonUI.toast(warning);
          await item({ itemId: row.id, addFile: attachment.id });
        } catch (error) { done(); problem.textContent = error.message; problem.hidden = false; }
      });
      const wrapper = element('div', 'crm-actions');
      wrapper.append(add, input);
      return wrapper;
    }

    function itemRow(row) {
      const block = element('div', 'fica-item');
      const box = element('input');
      box.type = 'checkbox';
      box.checked = row.done;
      box.disabled = !data.canEdit;
      box.addEventListener('change', () => item({ itemId: row.id, done: box.checked }));
      const label = element('label', 'check-field');
      label.append(box, row.label);
      const detail = [row.done && 'Done' + (row.date ? ' ' + formatDay(row.date) : ''), row.byName && 'by ' + row.byName,
        row.files.length && (row.files.length === 1 ? '1 file' : row.files.length + ' files'), row.note].filter(Boolean).join(' · ');
      const more = element('details');
      more.open = open.has(row.id);
      more.addEventListener('toggle', () => open[more.open ? 'add' : 'delete'](row.id));
      const date = dateRow('Day checked', { value: row.date, onChange: value => item({ itemId: row.id, date: value }) });
      const note = element('textarea');
      note.rows = 2;
      note.maxLength = 1000;
      note.value = row.note;
      note.addEventListener('change', () => item({ itemId: row.id, note: note.value }));
      date.input.disabled = note.disabled = !data.canEdit;
      more.append(element('summary', '', 'Date, note and files'), date, field('Note', note), files(row));
      if (data.canEdit) more.append(uploader(row));
      block.append(label);
      if (detail) block.append(element('span', 'field-hint', detail));
      block.append(more);
      return block;
    }

    function draw() {
      const parts = [];
      const checkedText = data.checked && 'Checked ' + formatDay(data.checked.date) + ' by ' + data.checked.byName +
        (data.checked.outstanding ? ', with ' + data.checked.outstanding + ' not done' : '') + '.';
      parts.push(statusLine(checkedText || labels[data.status] + '.', data.checked ? 'done' : ''));
      if (data.fileRemoved) parts.push(statusLine('A file was removed after this was checked. Check it again.', 'warn'));
      parts.push(element('p', 'form-note', data.disclaimer + ' The list of items is a starting point your agency can edit.'));

      const type = choice(Object.entries(typeNames), data.type);
      type.addEventListener('change', () => send('', 'PUT', { type: type.value }));
      type.disabled = !data.canEdit;
      parts.push(field('This file is for a', type), ...data.items.map(itemRow));
      if (data.otherFiles.length) parts.push(element('p', 'feature-status', 'Files not under an item'), files({ files: data.otherFiles }));

      const risk = choice([['', 'Not rated'], ['Low', 'Low'], ['Medium', 'Medium'], ['High', 'High']], data.risk);
      const reason = element('textarea');
      reason.rows = 2;
      reason.maxLength = 500;
      reason.value = data.riskReason;
      risk.addEventListener('change', () => send('', 'PUT', { risk: risk.value, riskReason: reason.value }));
      reason.addEventListener('change', () => send('', 'PUT', { riskReason: reason.value }));
      risk.disabled = reason.disabled = !data.canEdit;
      parts.push(field('Risk rating', risk), field('Reason for the rating', reason));

      if (data.canEdit) {
        const mark = saveButton({ label: data.checked ? 'Undo checked' : 'Mark as checked', primary: !data.checked, async save() {
          if (data.checked) {
            await send('/uncheck', 'POST', {});
            return { message: 'No longer marked as checked.' };
          }
          const missing = data.items.filter(row => !row.done).length;
          const gaps = [missing && (missing === 1 ? '1 item is not done' : missing + ' items are not done'), !data.risk && 'no risk rating is set'].filter(Boolean);
          if (gaps.length && await choose('Before you mark this file: ' + gaps.join(' and ') + '. You can carry on, and that is recorded.', ['Go back', 'Mark as checked']) !== 1) {
            return { message: 'Not marked.' };
          }
          if (!await send('/check', 'POST', {})) return { message: 'Not marked.' };
          return { message: 'Marked as checked.', undo: () => send('/uncheck', 'POST', {}) };
        } });
        parts.push(mark);
      }

      const ended = dateRow('Relationship ended', { value: data.ended, onChange: value => send('', 'PUT', { ended: value }) });
      ended.input.disabled = !data.canEdit;
      parts.push(ended, element('p', 'form-note', data.keepUntil ? 'Keep this file until ' + formatDay(data.keepUntil) + ' (five years on).'
        : 'When the relationship ends, a date to keep the file until shows here.'));
      parts.push(packControls(ctx, () => 'contact=' + encodeURIComponent(contact.id), 'Inspection pack'), problem);

      if (data.history.length || data.opened.length) {
        const history = element('details', 'workspace-disclosure');
        history.open = open.has('history');
        history.addEventListener('toggle', () => open[history.open ? 'add' : 'delete']('history'));
        const list = element('ul', 'people-history');
        list.append(...data.history.map(row => element('li', '', [at(row.at), row.byName, row.text, row.was?.note && 'note was: ' + row.was.note].filter(Boolean).join(' · '))));
        const opened = element('ul', 'people-history');
        opened.append(...data.opened.map(row => element('li', '', [at(row.at), row.byName, actions[row.action]].join(' · '))));
        history.append(element('summary', '', 'History'), list, element('p', 'form-note', 'Who has opened this file'), opened);
        parts.push(history);
      }
      problem.hidden = true;
      root.replaceChildren(...parts);
    }
    draw();
  }
});

// ---- All files ----

registerPage({
  name: 'fica',
  title: 'FICA files',
  group: 'records',
  order: 20,
  visible: ctx => ctx.can('fica.view'),
  async render(container, ctx) {
    const from = dateRow('From', { distance: false }), to = dateRow('To', { distance: false });
    const query = () => new URLSearchParams(Object.entries({ from: from.input.value, to: to.input.value }).filter(([, value]) => value)).toString();
    const list = element('ul', 'records');
    const summary = element('p', 'feature-status');
    summary.setAttribute('role', 'status');
    const index = saveButton({ label: 'CSV index', primary: false, async save() {
      saveBlob(await ctx.api('features/fica/index.csv?' + query(), { download: true }), 'fica-file-index.csv');
      return { message: 'Exported.' };
    } });
    let request = 0;

    async function load() {
      const current = ++request;
      summary.textContent = 'Loading files…';
      try {
        const data = await ctx.api('features/fica/files?' + query());
        if (current !== request) return data;
        index.hidden = !data.canIndex;
        list.replaceChildren(...data.rows.map(row => {
          const entry = element('li');
          const link = element('a', 'record');
          link.href = '#people/' + encodeURIComponent(row.contactId);
          const main = element('span', 'record-main');
          main.append(element('span', 'record-title', row.contactName), element('span', 'record-detail',
            [row.agentName, row.risk && row.risk + ' risk', row.checkedOn && 'checked ' + formatDay(row.checkedOn)].filter(Boolean).join(' · ')));
          link.append(main, element('span', 'record-status', labels[row.status]));
          entry.append(link);
          return entry;
        }));
        summary.textContent = data.rows.length ? data.rows.length + (data.rows.length === 1 ? ' file.' : ' files.')
          : 'No files yet. Open a contact and choose FICA file to start one.';
        return data;
      } catch (problem) { summary.textContent = problem.message; }
    }
    from.input.addEventListener('change', load);
    to.input.addEventListener('change', load);

    const filesPanel = element('section', 'panel people-panel');
    const dates = element('div', 'crm-fields');
    dates.append(from, to);
    filesPanel.append(element('h2', '', 'Files'), element('p', 'form-note', 'A record of what the agency checked. Choose dates to narrow the list and the pack.'),
      dates, summary, list, packControls(ctx, query, 'Inspection pack for these files'), index);
    container.append(filesPanel);
    const data = await load();
    if (data?.canChecklist) container.append(await checklistPanel(ctx));
  }
});

async function checklistPanel(ctx) {
  let saved = await ctx.api('features/fica/checklist');
  const section = element('section', 'panel people-panel');
  const boxes = Object.fromEntries(Object.entries(typeNames).map(([type, name]) => {
    const box = element('textarea');
    box.rows = 7;
    box.value = saved[type].map(row => row.label).join('\n');
    return [type, { box, label: field(name + ': one item per line', box) }];
  }));
  const save = saveButton({ label: 'Save checklist', async save() {
    const lines = value => value.split('\n').map(line => line.trim()).filter(Boolean);
    saved = await ctx.api('features/fica/checklist', { method: 'PUT', data: { person: lines(boxes.person.box.value), entity: lines(boxes.entity.box.value) } });
    return { message: 'Checklist saved.' };
  } });
  section.append(element('h2', '', 'Checklist'), element('p', 'form-note', 'A starting point. Change it to match your agency\'s own programme. Files already marked as checked keep the list they were checked against.'),
    boxes.person.label, boxes.entity.label, save);
  return section;
}
