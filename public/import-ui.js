// Importing contacts and listings from a file or pasted cells (docs/importing.md). One dialog for both: choose, match
// the columns, preview, import. The server reads the file and decides; nothing is saved before the last button.
import { button, choices, node } from './crm.js';
import { decodeText, exampleFile } from './import-file.js';

const byId = id => document.getElementById(id);
const shownRows = 100;
const rand = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 });
const many = (total, one, more = one + 's') => total.toLocaleString('en-ZA') + ' ' + (total === 1 ? one : more);

const kinds = {
  contacts: {
    path: 'people/import', action: 'contact.import', title: 'Import contacts', noun: 'contact', page: '#people', show: 'Show contacts',
    intro: 'Bring in a CSV file or cells from a spreadsheet, with a name and a phone number or email address for each person.',
    note: 'Importing does not record marketing permission, and your do-not-contact list still applies.'
  },
  listings: {
    path: 'listings/import', action: 'listing.import', title: 'Import listings', noun: 'listing', page: '#listings', show: 'Show listings',
    intro: 'Bring in a CSV file or cells from a spreadsheet, with a title or address, a suburb and a price for each property.',
    note: 'Listings without a status are saved as Draft. Photos are not imported, and nothing is fetched from links.'
  }
};

function save(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const anchor = node('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function setupImport({ api, onImported }) {
  const dialog = byId('import-dialog');
  const file = byId('import-file');
  const paste = byId('import-paste');
  const columnsArea = byId('import-columns');
  const results = byId('import-results');
  const preview = byId('import-preview');
  const commit = byId('import-commit');
  const fix = byId('import-fix');
  const done = byId('import-done');
  let kind, text = '', columns = {}, fixText = '', request = 0, saving = false;

  const say = (message = '') => { byId('import-feedback').textContent = message; };
  const working = message => {
    byId('import-progress').hidden = !message;
    if (message) say(message);
  };
  // Anything that changes what would be imported clears the preview, so only what was shown can be saved.
  function stale() {
    results.replaceChildren();
    fixText = '';
    commit.hidden = fix.hidden = done.hidden = true;
    commit.disabled = false;
  }
  function reset() {
    request++;
    text = '';
    columns = {};
    columnsArea.replaceChildren();
    preview.hidden = true;
    stale();
    working('');
    say();
  }

  function renderColumns(result) {
    columns = result.columns;
    const options = [['-1', 'Not imported'], ...result.header.map((name, index) =>
      [String(index), (name || 'Column ' + (index + 1)) + (result.sample[index] ? ' (e.g. ' + result.sample[index] + ')' : '')])];
    columnsArea.replaceChildren(...result.fields.map(({ key, label }) => {
      const select = node('select');
      choices(select, options, String(columns[key]));
      select.addEventListener('change', () => {
        columns[key] = Number(select.value);
        stale();
        skipped(result.header);
      });
      const wrapper = node('label', label, 'field');
      wrapper.append(select);
      return wrapper;
    }), node('p', '', 'form-note crm-wide'));
    skipped(result.header);
  }
  function skipped(header) {
    const used = new Set(Object.values(columns));
    const names = header.filter((name, index) => name && !used.has(index));
    columnsArea.lastElementChild.textContent = names.length ? 'Columns left out: ' + names.slice(0, 20).join(', ') + (names.length > 20 ? ' and more' : '') + '.' : '';
  }

  async function read(source) {
    reset();
    const current = request;
    text = source;
    working('Reading the rows…');
    try {
      const result = await api(kinds[kind].path, { method: 'POST', data: { csv: text, inspect: true } });
      if (current !== request) return;
      renderColumns(result);
      preview.hidden = false;
      working('');
      say(many(result.rowCount, 'row') + ' found. ' + (result.headings ? 'Check the matching below, then preview.'
        : 'The first row looks like a record, so it is imported too. Choose each column below.'));
    } catch (error) {
      if (current !== request) return;
      working('');
      say(error.message);
    }
  }

  function detail(row) {
    if (row.status !== 'ready') return row.reason;
    if (kind === 'listings') {
      return [row.place, rand.format(row.price), { buy: 'For sale', rent: 'To let' }[row.offer], ...row.notes].filter(Boolean).join(' · ');
    }
    return [...row.changes.map(change => change.from + ' saved as ' + change.to), row.doNotContact && 'On your do-not-contact list']
      .filter(Boolean).join(' · ');
  }
  function group(title, rows) {
    if (!rows.length) return [];
    const list = node('ul', '', 'records crm-preview');
    list.tabIndex = 0;
    list.setAttribute('aria-label', title);
    list.append(...rows.slice(0, shownRows).map(row => node('li', ['Row ' + row.row, row.name, detail(row)].filter(Boolean).join(' · '))));
    if (rows.length > shownRows) list.append(node('li', 'And ' + many(rows.length - shownRows, 'more row') + '.'));
    return [node('h3', title + ' (' + rows.length.toLocaleString('en-ZA') + ')'), list];
  }
  function renderResults(result, saved) {
    const { ready, duplicate, invalid } = result.counts;
    const restored = result.rows.reduce((total, row) => total + (row.changes?.filter(change => change.restored).length ?? 0), 0);
    results.replaceChildren(
      ...restored ? [node('p', many(restored, 'number') + (restored === 1 ? ' had lost its' : ' had lost their') + ' leading 0 and ' +
        (restored === 1 ? 'is' : 'are') + ' saved with +27.', 'form-note')] : [],
      ...group('Need fixing', result.rows.filter(row => row.status === 'invalid')),
      ...group('Already there', result.rows.filter(row => row.status === 'duplicate')),
      ...group(saved ? 'Imported' : 'New', result.rows.filter(row => row.status === 'ready')));
    fixText = result.fix;
    fix.hidden = !fixText;
    say((saved ? many(result.added, kinds[kind].noun) + ' imported' : ready + ' new') + ' · ' + duplicate + ' already there · ' + invalid + ' to fix' +
      (saved ? '.' : '. Nothing is saved yet.'));
  }

  async function run(apply) {
    if (saving || !text) return;
    const current = ++request;
    const controls = [...columnsArea.querySelectorAll('select'), file, paste, byId('import-paste-read'), preview, commit];
    saving = apply;
    for (const control of controls) control.disabled = true;
    stale();
    working(apply ? 'Importing…' : 'Checking the rows…');
    try {
      const result = await api(kinds[kind].path, { method: 'POST', data: { csv: text, columns, commit: apply } });
      if (current !== request) return;
      working('');
      renderResults(result, apply);
      if (apply) {
        done.hidden = false;
        preview.hidden = true;
        done.focus();
        await onImported(kind);
      } else {
        commit.hidden = !result.counts.ready;
        commit.textContent = 'Import ' + many(result.counts.ready, kinds[kind].noun);
      }
    } catch (error) {
      if (current !== request) return;
      working('');
      say(error.message);
    } finally {
      saving = false;
      for (const control of controls) control.disabled = false;
      // Disabling dropped the keyboard's place; put it back on Preview, never on the button that saves.
      if (current === request && !preview.hidden) preview.focus({ preventScroll: true });
    }
  }

  function open(chosen) {
    kind = chosen;
    byId('import-title').textContent = kinds[kind].title;
    byId('import-intro').textContent = kinds[kind].intro;
    byId('import-note').textContent = kinds[kind].note;
    done.textContent = kinds[kind].show;
    file.value = paste.value = '';
    reset();
    dialog.showModal();
  }

  // Buttons anywhere in the app open it.
  document.addEventListener('click', event => {
    const chosen = event.target.closest('[data-import]')?.dataset.import;
    if (chosen) open(chosen);
  });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  byId('import-close').addEventListener('click', () => { if (!saving) dialog.close(); });
  dialog.addEventListener('close', reset);
  file.addEventListener('change', async () => {
    const chosen = file.files[0];
    if (!chosen) return;
    paste.value = '';
    reset();
    try {
      // The size is checked before the file is read into memory.
      if (chosen.size > 2_500_000) throw new Error('This file is too large. Import up to 2 000 rows, about 2 MB, at a time.');
      await read(decodeText(new Uint8Array(await chosen.arrayBuffer())));
    } catch (error) { say(error.message); }
  });
  paste.addEventListener('input', () => { if (text) reset(); });
  byId('import-paste-read').addEventListener('click', () => {
    file.value = '';
    void read(paste.value);
  });
  byId('import-example').addEventListener('click', () => save(exampleFile(kind), 'sylon-' + kind + '-example.csv'));
  preview.addEventListener('click', () => void run(false));
  commit.addEventListener('click', () => void run(true));
  fix.addEventListener('click', () => save('\ufeff' + fixText, 'sylon-' + kind + '-to-fix.csv'));
  done.addEventListener('click', () => {
    dialog.close();
    location.hash = kinds[kind].page;
  });
}
