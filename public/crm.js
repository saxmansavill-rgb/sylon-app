import { setupRecordSheet } from './record-sheet.js';
import { contactChoices, contactPicker } from './contact-picker.js';
import { clearSections, hasSections, mountSections } from './record-sections.js';
import { withMessage } from './message-ui.js';

const byId = id => document.getElementById(id);
const activeTime = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
// Managers see when each member was last active (F4); null means no signed-in request since this was recorded.
const lastActive = member => !Object.hasOwn(member, 'lastActiveAt') ? '' :
  member.lastActiveAt ? 'Last active ' + activeTime.format(new Date(member.lastActiveAt)) : 'No activity recorded yet';

export function node(tag, text = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
}

export function button(text, action) {
  const element = node('button', text, 'sylon-btn button secondary');
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

export function choices(control, items, selected = []) {
  const values = Array.isArray(selected) ? selected : [selected];
  control.replaceChildren(...items.map(([value, text]) => new Option(text, value, false, values.includes(value))));
}

// "Show more" under a list the server sends a page at a time. Each click asks for one more page (up to ten);
// a new filter (`key`) starts again from one page.
export function pager(list, size, load) {
  let limit = size;
  let key;
  const more = button('Show more', () => {
    limit = Math.min(limit + size, size * 10);
    more.disabled = true;
    load();
  });
  more.hidden = true;
  list.after(more);
  return {
    limit(forKey) {
      if (forKey !== key) { key = forKey; limit = size; }
      return limit;
    },
    update(shown, total) {
      more.hidden = shown >= total || limit >= size * 10;
      more.disabled = false;
    }
  };
}

export const showing = (total, shown) => total > shown ? ' · showing ' + shown : '';

export function values(value) {
  return value.split(',').map(part => part.trim()).filter(Boolean);
}

// Call, WhatsApp and Email buttons for what the server says may be offered (src/reach.mjs).
export function reachActions(reach) {
  if (!reach) return [];
  const actions = node('div', '', 'crm-actions reach-actions');
  for (const [label, href, newTab] of [
    ['Call', reach.call && 'tel:' + reach.call],
    ['WhatsApp', reach.whatsapp && 'https://wa.me/' + reach.whatsapp, true],
    ['Email', reach.email && 'mailto:' + encodeURIComponent(reach.email).replace('%40', '@')]
  ]) {
    if (!href) continue;
    const link = node('a', label, 'sylon-btn button secondary');
    link.href = href;
    if (newTab) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
    actions.append(link);
  }
  return [...(actions.children.length ? [actions] : []), ...(reach.note ? [node('p', reach.note, 'form-note')] : [])];
}

export function feedback(id, message = '') {
  const target = byId(id);
  target.textContent = message;
  target.hidden = !message;
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = node('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function relatedLink(label, page, id) {
  const link = node('a', label);
  link.href = '#' + page + '/' + id;
  return link;
}

export function setupCRM({ api, filters, getWorkspace, restartSession, onChanged, startWork, nextContact, showRecap, openMember }) {
  const filter = byId('people-filters');
  const bulkForm = byId('people-bulk');
  const selectButton = byId('people-select');
  const personDialog = byId('person-dialog');
  const form = byId('person-form');
  const mergeForm = byId('person-merge-form');
  const customFields = byId('person-custom-fields');
  const csvDialog = byId('people-import-dialog');
  let session;
  let agency;
  let person;
  let duplicate;
  let csv = '';
  let columns = {};
  let page = 1;
  let peopleRequest = 0;
  let searchTimer;
  let currentPage;
  let mergeRequest = 0;
  let csvRequest = 0;
  let agencyRequest = 0;
  let rosterRequest;
  let busy = false;
  const profile = setupRecordSheet({ dialog: personDialog, route: '#people', label: 'Contact', canClose: () => !busy });

  // What this member may do (F6). Desktop and demo have no pilot session here: one person who may do everything.
  const may = (action, atLeast) => SylonUI.can(session, action, atLeast);

  // Remembered filters (F7): the agent, stage, sort and list come back on the next visit; the search box does not.
  let restored = false;
  async function restore() {
    if (restored || !filters) return;
    await filters.load();
    restored = true;
    const saved = filters.get('people');
    filters.fill(filter.elements.agent, saved.agent);
    filter.elements.stage.value = saved.stage ?? '';
    filter.elements.sort.value = saved.sort ?? 'name';
    filter.elements.archived.value = saved.archived ?? '0';
  }
  const rememberFilters = () => filters?.save('people', { agent: filter.elements.agent.value, stage: filter.elements.stage.value,
    sort: filter.elements.sort.value, archived: filter.elements.archived.value });

  function query(pageNumber) {
    const params = new URLSearchParams(new FormData(filter));
    if (pageNumber) params.set('page', pageNumber);
    return params.toString();
  }

  async function loadPeople(requested = 1) {
    const request = ++peopleRequest;
    const summary = byId('people-summary');
    const list = byId('people-records');
    const previous = byId('people-prev');
    const next = byId('people-next');
    summary.textContent = 'Loading contacts…';
    previous.disabled = next.disabled = true;
    try {
      await restore();
      const result = await api('people?' + query(requested));
      if (request !== peopleRequest) return;
      if (requested > 1 && !result.items.length) return loadPeople(Math.max(1, Math.ceil(result.total / result.pageSize)));
      selectButton.hidden = !may('contact.assign') || filter.elements.archived.value === '1';
      page = requested;
      const forAgent = filter.elements.agent.value ? ' for ' + filters.name(filter.elements.agent.value) : '';
      summary.textContent = result.total ? result.total + (result.total === 1 ? ' contact' : ' contacts') + forAgent :
        filter.elements.q.value || filter.elements.stage.value || forAgent ? 'No contacts match these filters.' :
          filter.elements.archived.value === '1' ? 'No archived contacts.' : 'Add or import a contact to get started.';
      byId('people-first').hidden = Boolean(result.total || filter.elements.q.value || filter.elements.stage.value || forAgent ||
        filter.elements.archived.value === '1');
      bulkForm.hidden = true;
      list.replaceChildren(...result.items.map(row => {
        const item = node('li');
        if (may('contact.assign') && !row.archivedAt && selectButton.getAttribute('aria-pressed') === 'true') {
          item.className = 'crm-selectable';
          const checkbox = node('input');
          checkbox.type = 'checkbox';
          checkbox.value = row.id;
          checkbox.setAttribute('aria-label', 'Select ' + row.name);
          checkbox.addEventListener('change', () => {
            bulkForm.hidden = !list.querySelector('input:checked');
          });
          item.append(checkbox);
        }
        const link = relatedLink('', 'people', row.id);
        link.className = 'record';
        const main = node('span', '', 'record-main');
        main.append(node('span', row.name, 'record-title'));
        const details = [row.phones[0], row.emails[0], row.source].filter(Boolean).join(' · ');
        if (details) main.append(node('span', details, 'record-detail'));
        link.append(main, node('span', row.stage, 'record-status'));
        item.append(link);
        return item;
      }));
      byId('people-pages').hidden = result.total <= result.pageSize;
      previous.disabled = page <= 1;
      next.disabled = page * result.pageSize >= result.total;
    } catch (error) {
      if (request === peopleRequest) {
        list.replaceChildren();
        summary.textContent = error.message;
      }
    }
  }

  function field(label, control) {
    const wrapper = node('label', label, 'field');
    wrapper.append(control);
    return wrapper;
  }

  function customRow(saved = { name: '', type: 'text', value: '' }) {
    const row = node('div', '', 'crm-custom-row');
    const name = node('input');
    name.required = true;
    name.maxLength = 60;
    name.value = saved.name;
    const type = node('select');
    choices(type, [['text', 'Text'], ['number', 'Number'], ['date', 'Date'], ['boolean', 'Yes / No']], saved.type);
    const valueLabel = node('label', 'Value', 'field');
    const updateValue = (value = '') => {
      const control = node(type.value === 'boolean' ? 'select' : 'input');
      if (type.value === 'boolean') choices(control, [['true', 'Yes'], ['false', 'No']], String(value === true));
      else {
        control.type = type.value;
        control.maxLength = 240;
        control.required = type.value !== 'text';
        if (type.value === 'number') control.step = 'any';
        control.value = value;
      }
      valueLabel.replaceChildren('Value', control);
    };
    updateValue(saved.value);
    type.addEventListener('change', () => updateValue());
    row.append(field('Field name', name), field('Type', type), valueLabel, button('Remove', () => row.remove()));
    row.read = () => {
      const input = valueLabel.lastElementChild.value;
      return { name: name.value, type: type.value, value: type.value === 'number' ? Number(input) : type.value === 'boolean' ? input === 'true' : input };
    };
    return row;
  }

  function renderContext(data) {
    const region = byId('person-context');
    region.replaceChildren();
    region.hidden = !data;
    if (!data) return;
    const details = node('details', '', 'workspace-disclosure');
    const content = node('div', '', 'contact-context');
    details.append(node('summary', 'Related work'), content);
    region.append(...withMessage(reachActions(data.reach), data.reach, { kind: 'contact', id: data.contact.id }), details);
    const { contact, related, listings, appointments, conversations, activity, leads = [], leadAttribution, inboxThreads = [], tasks = [], deals = [] } = data;
    const links = [
      ['Conversations', conversations.map(row => relatedLink(row.channel + (row.nextAction ? ' · ' + row.nextAction : ''), 'inbox/logged', row.id))],
      ['Listings', listings.map(row => relatedLink(row.title, 'listings', row.id))],
      ['Appointments', appointments.map(row => relatedLink(row.title, 'calendar', row.id))],
      ['Enquiries and property activity', leads.map(row => relatedLink(({ enquiry: 'Enquiry', property_viewed: 'Viewed a property', property_saved: 'Saved a property' }[row.kind] ?? 'Enquiry') + ' · ' + row.source, 'leads', row.id))],
      ['Follow-ups', tasks.map(row => relatedLink(row.title, 'tasks', row.id))],
      ['Deals', deals.map(row => relatedLink(row.title + ' · ' + row.stage, 'deals', row.id))],
      ['Inbox', inboxThreads.map(row => relatedLink(row.channel + ' · ' + row.name, 'inbox', row.id))],
      ['Related people', related.map(row => relatedLink(row.name, 'people', row.id))],
      ['Recent activity', activity.map(row => relatedLink('Draft prepared', 'inbox/logged', row.recordId))]
    ];
    for (const [label, items] of links) {
      if (!items.length) continue;
      const group = node('div');
      group.append(node('strong', label), ...items);
      content.append(group);
    }
    const next = nextContact(contact.id);
    const work = node('div', '', 'crm-actions');
    if (!contact.archivedAt) {
      // Only what this member may add is offered (F6): read-only members get the recap alone.
      work.append(...[may('task.edit') && button('Add follow-up', () => { profile.close({ restore: false }); startWork('tasks', { contactId: contact.id }); }),
        may('deal.edit') && button('New deal', () => { profile.close({ restore: false }); startWork('deals', { contactId: contact.id }); }),
        button('Contact recap', () => { profile.close({ restore: false }); showRecap(contact.id); })].filter(Boolean));
      const history = node('a', 'Workflow history');
      history.href = '#workflows/contact-' + contact.id;
      work.append(history);
    }
    if (next) work.append(next);
    if (work.children.length) content.append(work);
    if (leadAttribution) content.append(node('p', 'First enquiry · ' + leadAttribution.first + '  |  Latest activity · ' + leadAttribution.latest, 'form-note'));
    if (contact.mergedInto) content.append(relatedLink('Open the primary contact', 'people', contact.mergedInto));
    if (contact.ownerId && agency) {
      const owner = agency.members.find(row => row.id === contact.ownerId);
      content.append(node('p', 'Assigned to ' + (owner?.name ?? 'a former agency member'), 'form-note'));
    }
  }

  function renderPerson(data) {
    mergeRequest++;
    person = data;
    const row = data?.contact;
    feedback('person-feedback');
    mergeForm.hidden = true;
    byId('person-options').open = false;
    form.reset();
    byId('person-title').textContent = row?.name ?? 'New contact';
    for (const key of ['name', 'stage', 'kind', 'source', 'notes']) {
      if (row) form.elements[key].value = row[key];
    }
    for (const key of ['phones', 'emails', 'tags']) form.elements[key].value = row?.[key].join(', ') ?? '';
    for (const control of form.querySelectorAll('[name=blockedChannels]')) control.checked = row?.blockedChannels.includes(control.value) ?? false;
    // Branch managers give contacts to people in their branch; agency-wide managers to anyone (F6).
    const myBranch = agency?.members.find(member => member.id === agency.accountId)?.branchId;
    const ownerOptions = agency?.members.filter(member => may('contact.assign', 'agency') || member.branchId === myBranch).map(member => [member.id, member.name]) ?? [];
    if (row?.ownerId && !ownerOptions.some(([id]) => id === row.ownerId)) ownerOptions.push([row.ownerId, 'Former agency member']);
    choices(form.elements.ownerId, [['', 'Unassigned'], ...ownerOptions], row?.ownerId ?? session?.account.id ?? '');
    choices(form.elements.relatedIds, contactChoices([], row?.relatedIds ?? []), row?.relatedIds ?? []);
    contactPicker(form.elements.relatedIds, api, { exclude: [row?.id] });
    customFields.replaceChildren(...(row?.customFields ?? []).map(customRow));
    renderContext(data);
    // The server says whether this member may change this contact and its agent; a new one is theirs to add.
    const canEdit = (row ? data?.canEdit !== false : may('contact.edit')) && !row?.mergedInto;
    const canAssign = row ? data?.canAssign !== false : may('contact.assign');
    for (const control of form.elements) control.disabled = !canEdit;
    byId('person-owner-label').hidden = !agency || !canAssign;
    form.elements.ownerId.disabled = !canEdit || !agency || !canAssign;
    byId('person-save').hidden = !canEdit;
    byId('person-archive').hidden = !row || !canEdit;
    byId('person-archive').textContent = row?.archivedAt ? 'Restore contact' : 'Archive contact';
    byId('person-merge').hidden = !row || row.archivedAt || !canAssign;
    if (row) mountSections(byId('person-sections'), 'contact', row, data);
    else clearSections(byId('person-sections'));

  }

  function busyButton(control, active) {
    busy = active;
    control.disabled = active;
  }


  function searchPeople() {
    clearTimeout(searchTimer);
    loadPeople();
  }
  filter.addEventListener('submit', event => {
    event.preventDefault();
    searchPeople();
  });
  filter.elements.q.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadPeople, 220);
  });
  filter.addEventListener('change', event => {
    if (event.target === filter.elements.q) return;
    rememberFilters();
    if (event.target === filter.elements.archived) {
      selectButton.setAttribute('aria-pressed', 'false');
      selectButton.textContent = 'Select contacts';
    }
    searchPeople();
  });
  selectButton.addEventListener('click', () => {
    const selected = selectButton.getAttribute('aria-pressed') === 'true';
    selectButton.setAttribute('aria-pressed', String(!selected));
    selectButton.textContent = selected ? 'Select contacts' : 'Done selecting';
    loadPeople(page);
  });
  byId('person-options').addEventListener('invalid', () => { byId('person-options').open = true; }, true);
  byId('person-context').addEventListener('click', event => {
    const link = event.target.closest('a');
    if (link?.hash && !link.hash.startsWith('#people/')) profile.close({ restore: false });
  });
  bulkForm.elements.action.addEventListener('change', () => {
    const action = bulkForm.elements.action.value;
    const control = node(action === 'tag' ? 'input' : 'select');
    control.name = 'value';
    control.required = action === 'tag';
    control.maxLength = 35;
    if (action === 'stage') choices(control, ['New', 'Working', 'Nurture', 'Client', 'Closed'].map(stage => [stage, stage]));
    if (action === 'owner') choices(control, [['', 'Unassigned'], ...(agency?.members ?? []).map(row => [row.id, row.name])]);
    byId('people-bulk-value').replaceChildren(action === 'stage' ? 'Stage' : action === 'tag' ? 'Tag' : 'Agent', control);
  });
  bulkForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const ids = [...byId('people-records').querySelectorAll('input:checked')].map(control => control.value);
    if (!ids.length || !confirm('Apply this change to ' + ids.length + ' selected contacts?')) return;
    const done = SylonUI.beginButton(event.submitter ?? bulkForm.querySelector('[type=submit]'));
    if (!done) return;
    busy = true;
    try {
      await api('people/bulk', { method: 'POST', data: { ids, ...Object.fromEntries(new FormData(bulkForm)) } });
      await onChanged();
      await loadPeople(page);
      byId('people-summary').textContent += ' · Selection updated.';
      done('Selection updated.');
    } catch (error) { byId('people-summary').textContent = error.message; }
    finally { done(); busy = false; }
  });
  byId('people-prev').addEventListener('click', () => loadPeople(page - 1));
  byId('people-next').addEventListener('click', () => loadPeople(page + 1));
  // The first-run buttons press the page's own controls.
  for (const control of document.querySelectorAll('[data-press]')) control.addEventListener('click', () => byId(control.dataset.press).click());
  byId('people-add').addEventListener('click', () => {
    profile.create('New contact');
    renderPerson(null);
    form.elements.name.focus({ preventScroll: true });
  });
  byId('person-field-add').addEventListener('click', () => {
    if (customFields.children.length < 20) customFields.append(customRow());
  });
  document.querySelectorAll('[data-close-dialog]').forEach(control => control.addEventListener('click', () => {
    if (!busy) byId(control.dataset.closeDialog).close();
  }));
  personDialog.addEventListener('close', () => {
    if (!personDialog.open) mergeRequest++;
  });
  byId('people-export').addEventListener('click', async event => {
    const done = SylonUI.beginButton(event.currentTarget);
    if (!done) return;
    try {
      download(await api('people.csv?' + query(), { download: true }), 'sylon-contacts.csv');
      done('Contacts exported.');
    }
    catch (error) { byId('people-summary').textContent = error.message; }
    finally { done(); }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const id = person?.contact.id;
    const raw = new FormData(form);
    const data = Object.fromEntries(raw);
    for (const key of ['phones', 'emails', 'tags']) data[key] = values(data[key]);
    for (const key of ['relatedIds', 'blockedChannels']) data[key] = raw.getAll(key);
    data.customFields = Array.from(customFields.children, row => row.read());
    const control = byId('person-save');
    const done = SylonUI.beginButton(control);
    if (!done) return;
    busy = true;
    try {
      await api('people' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', version: person?.version, data });
      await done('Contact saved.');
      profile.close();
      await onChanged();
      await loadPeople(page);
      byId('people-summary').textContent += ' · Contact saved.';
    } catch (error) { feedback('person-feedback', error.message); }
    finally { done(); busy = false; }
  });

  byId('person-archive').addEventListener('click', async event => {
    if (busy) return;
    const { contact, version } = person;
    const control = event.currentTarget;
    const action = contact.archivedAt ? 'restore' : 'archive';
    busyButton(control, true);
    try {
      const path = 'people/' + contact.id;
      const archived = action === 'archive';
      const result = await api(path, { method: 'POST', version, data: { action } });
      profile.close();
      const undo = {
        label: 'Undo',
        async onClick() {
          try {
            await api(path, { method: 'POST', version: result.version, data: { action: 'restore' } });
            await onChanged();
            await loadPeople(page);
            SylonUI.toast(contact.name + ' restored.');
          } catch (error) {
            SylonUI.toast(error.message);
          }
        }
      };
      SylonUI.toast(contact.name + (archived ? ' archived.' : ' restored.'), archived ? { action: undo } : undefined);
      await onChanged();
      await loadPeople(page);
      if (document.activeElement === document.body) filter.elements.archived.focus();
    } catch (error) { feedback('person-feedback', error.message); }
    finally { busyButton(control, false); }
  });

  byId('person-merge').addEventListener('click', () => {
    choices(mergeForm.elements.duplicateId, [['', 'Choose a contact']]);
    contactPicker(mergeForm.elements.duplicateId, api, { exclude: [person.contact.id] });
    mergeForm.hidden = false;
    mergeForm.elements.duplicateId.focus();
    duplicate = undefined;
    byId('person-merge-confirm').disabled = true;
    byId('person-merge-preview').textContent = '';
  });
  byId('person-merge-cancel').addEventListener('click', () => {
    if (busy) return;
    mergeForm.hidden = true;
    mergeRequest++;
    byId('person-merge').focus();
  });
  mergeForm.elements.duplicateId.addEventListener('change', async event => {
    const id = event.target.value;
    const request = ++mergeRequest;
    duplicate = undefined;
    byId('person-merge-confirm').disabled = true;
    byId('person-merge-preview').textContent = id ? 'Loading merge preview…' : '';
    if (!id) return;
    try {
      const other = await api('people/' + id);
      if (request !== mergeRequest) return;
      duplicate = other;
      const methods = [...other.contact.phones, ...other.contact.emails].join(', ');
      byId('person-merge-preview').textContent = 'Keep ' + person.contact.name + ' as the primary record. Move ' + other.contact.name +
        '’s notes, contact methods, restrictions and ' + other.conversations.length + ' linked conversations.' + (methods ? ' Contact methods: ' + methods : '');
      byId('person-merge-confirm').disabled = false;
    } catch (error) {
      if (request === mergeRequest) byId('person-merge-preview').textContent = error.message;
    }
  });
  mergeForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!duplicate || busy) return;
    const control = byId('person-merge-confirm');
    busyButton(control, true);
    try {
      await api('people/merge', { method: 'POST', data: {
        primaryId: person.contact.id, duplicateId: duplicate.contact.id, primaryVersion: person.version, duplicateVersion: duplicate.version
      } });
      profile.close();
      await onChanged();
      await loadPeople(page);
    } catch (error) { feedback('person-feedback', error.message); }
    finally { busyButton(control, false); }
  });

  const preview = byId('people-csv-check');
  const commit = byId('people-csv-commit');
  byId('people-import').addEventListener('click', () => {
    byId('people-csv-file').value = '';
    byId('people-csv-columns').replaceChildren();
    byId('people-csv-preview').replaceChildren();
    feedback('people-csv-feedback');
    csv = '';
    columns = {};
    preview.disabled = commit.disabled = true;
    csvDialog.showModal();
  });
  csvDialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  csvDialog.addEventListener('close', () => { csvRequest++; csv = ''; });
  byId('people-csv-file').addEventListener('change', async event => {
    const request = ++csvRequest;
    const file = event.target.files[0];
    preview.disabled = commit.disabled = true;
    byId('people-csv-columns').replaceChildren();
    byId('people-csv-preview').replaceChildren();
    if (!file) return;
    try {
      if (file.size > 500_000) throw new Error('Choose a smaller CSV file.');
      const input = await file.text();
      const { header } = await api('people/import', { method: 'POST', data: { csv: input, inspect: true } });
      if (request !== csvRequest) return;
      csv = input;
      columns = {};
      const headers = [['-1', 'Skip'], ...header.map((name, i) => [String(i), name || 'Column ' + (i + 1)])];
      const fields = Object.entries({ name: 'Name', phone: 'Phone', email: 'Email', stage: 'Stage', type: 'Type', source: 'Source', tags: 'Tags' });
      byId('people-csv-columns').replaceChildren(...fields.map(([key, label]) => {
        const select = node('select');
        columns[key] = header.findIndex(name => name.trim().toLowerCase() === key);
        choices(select, headers, String(columns[key]));
        select.addEventListener('change', () => {
          columns[key] = Number(select.value);
          commit.disabled = true;
          byId('people-csv-preview').replaceChildren();
        });
        return field(label, select);
      }));
      preview.disabled = false;
      feedback('people-csv-feedback', 'Match your columns, then preview the import.');
    } catch (error) {
      if (request === csvRequest) feedback('people-csv-feedback', error.message);
    }
  });

  async function runImport(apply) {
    if (busy || !csv) return;
    const request = ++csvRequest;
    const controls = [...byId('people-csv-columns').querySelectorAll('select'), byId('people-csv-file'), preview];
    busy = true;
    for (const control of [...controls, commit]) control.disabled = true;
    try {
      const result = await api('people/import', { method: 'POST', data: { csv, columns, commit: apply } });
      if (request !== csvRequest) return;
      const ready = result.rows.filter(row => row.status === 'ready').length;
      const skipped = result.rows.length - ready;
      byId('people-csv-preview').replaceChildren(...result.rows.map(row =>
        node('li', 'Row ' + row.row + ' · ' + (row.name ? row.name + ' · ' : '') +
          (row.status === 'ready' ? apply ? 'Imported' : 'Ready' : row.status === 'duplicate' ? 'Duplicate' : row.reason))));
      feedback('people-csv-feedback', (apply ? result.added + ' imported' : ready + ' ready') + ' · ' + skipped + ' skipped');
      if (apply) {
        await onChanged();
        await loadPeople();
      } else commit.disabled = ready === 0;
    } catch (error) { feedback('people-csv-feedback', error.message); }
    finally {
      busy = false;
      for (const control of controls) control.disabled = false;
    }
  }
  preview.addEventListener('click', () => runImport(false));
  commit.addEventListener('click', () => runImport(true));

  const teamForm = byId('agency-team');
  const inviteForm = byId('agency-invite');
  const branchForm = byId('agency-branch');
  function resetTeam() {
    delete teamForm.dataset.id;
    teamForm.reset();
    byId('agency-team-reset').hidden = true;
    if (agency) {
      choices(teamForm.elements.branchId, agency.branches.filter(row => agency.teamBranches.includes(row.id)).map(row => [row.id, row.name]));
      teamMembers(teamForm.elements.branchId.value);
    }
  }
  function rosterRow(name, subtitle, actions) {
    const item = node('li', '', 'crm-roster-row');
    const title = node('div');
    title.append(node('strong', name));
    if (subtitle) title.append(node('span', subtitle, 'record-detail'));
    const controls = node('div', '', 'crm-actions');
    controls.append(...actions);
    item.append(title, controls);
    return item;
  }
  async function agencyAction(data) {
    if (busy) return;
    busy = true;
    try {
      const result = await api('agency', { method: 'POST', data });
      if (result.changed) restartSession({ notifyTabs: true });
      else {
        agencyRequest++;
        rosterRequest = undefined;
        renderAgency(result.agency);
        await onChanged();
        feedback('agency-feedback', 'Agency settings saved.');
      }
      return true;
    } catch (error) { feedback('agency-feedback', error.message); }
    finally { busy = false; }
  }

  async function invite(email, role, resend = false, branchId = inviteForm.elements.branchId.value) {
    if (busy) return;
    busy = true;
    try {
      let result;
      if (agency?.emailInvitations) {
        if (resend) {
          const list = await api('team-invitations');
          const previous = list.invitations.find(row => row.email === email && row.role === role && row.delivery !== 'revoked' && Date.parse(row.expiresAt) > Date.now());
          result = previous ? await api('team-invitations/resend', { method: 'POST', data: { id: previous.id } }) :
            await api('team-invitations', { method: 'POST', data: { email, role, branchId, requestId: SylonUI.newKey() } });
        } else result = await api('team-invitations', { method: 'POST', data: { email, role, branchId, requestId: SylonUI.newKey() } });
        byId('agency-link-label').hidden = result.delivery === 'sent';
        if (result.delivery !== 'sent') {
          const copied = await api('team-invitations/copy', { method: 'POST', data: { id: result.id } });
          byId('agency-link').value = copied.url; byId('agency-link').select();
        }
      } else {
        result = await api('agency/invites', { method: 'POST', data: { email, role, branchId } });
        byId('agency-link').value = location.origin + '/#invite=' + encodeURIComponent(result.token);
        byId('agency-link-label').hidden = false;
        byId('agency-link').select();
      }
      await loadAgency(true);
      feedback('agency-feedback', result.delivery === 'sent' ? 'Invitation emailed to ' + result.email + '.' :
        result.delivery === 'not-configured' ? 'Email is not connected. Share this private invitation link with ' + result.email + '.' :
          'Invite link ready to share with ' + result.email + '.');
    } catch (error) { feedback('agency-feedback', error.message); }
    finally { busy = false; }
  }

  // Agency settings (F6): branches, members with their role and branch, invites and teams. Each control appears only
  // when the server says this member may use it; the server checks every change again.
  const roleLabel = role => agency?.roleLabels?.[role] ?? role;
  const branchName = id => agency?.branches.find(row => row.id === id)?.name ?? '';
  const branchOptions = ids => agency.branches.filter(row => ids.includes(row.id)).map(row => [row.id, row.name]);
  function teamMembers(branchId) {
    choices(teamForm.elements.members, agency.members.filter(row => row.branchId === branchId).map(row => [row.id, row.name]),
      [...teamForm.elements.members.selectedOptions].map(option => option.value));
  }
  function resetBranch() {
    delete branchForm.dataset.id;
    branchForm.reset();
    branchForm.hidden = true;
    byId('agency-branch-new').hidden = !agency?.canCreateBranch;
  }
  function editBranch(branch) {
    branchForm.hidden = false;
    byId('agency-branch-new').hidden = true;
    if (branch) branchForm.dataset.id = branch.id; else delete branchForm.dataset.id;
    for (const key of ['name', 'tradingName', 'ffcNumber', 'address', 'phone']) branchForm.elements[key].value = branch?.[key] ?? '';
    // Managers are chosen from the branch's own members, so a new branch gets them once people move there.
    byId('agency-branch-managers').hidden = !branch;
    choices(branchForm.elements.managerIds, agency.members.filter(row => row.branchId === branch?.id).map(row => [row.id, row.name]), branch?.managerIds ?? []);
    branchForm.elements.name.focus();
  }
  function memberControls(member) {
    const actions = [];
    if (member.canSetRole) {
      const role = node('select');
      role.setAttribute('aria-label', 'Role for ' + member.name);
      choices(role, [...new Set([member.role, ...agency.inviteRoles])].map(value => [value, roleLabel(value)]), member.role);
      role.addEventListener('change', async () => {
        if (!await agencyAction({ action: 'set-role', id: member.id, role: role.value })) role.value = member.role;
      });
      actions.push(role);
    }
    if (member.canMove && agency.branches.length > 1) {
      const branch = node('select');
      branch.setAttribute('aria-label', 'Branch for ' + member.name);
      choices(branch, agency.branches.map(row => [row.id, row.name]), member.branchId);
      branch.addEventListener('change', async () => {
        if (!await agencyAction({ action: 'move-member', id: member.id, branchId: branch.value })) branch.value = member.branchId;
      });
      actions.push(branch);
    }
    if (member.canRemove) {
      actions.push(button('Remove access', async () => {
        try {
          const counts = await api('handover/' + member.id);
          const work = Object.entries(counts).filter(([, count]) => count).map(([label, count]) => count + ' ' + label).join(', ');
          const prompt = 'Remove agency access for ' + member.name + '?' +
            (work ? ' Open work: ' + work + '. Managers can access these records and reassign them.' : ' There is no open work assigned to this member.');
          if (confirm(prompt)) await agencyAction({ action: 'remove-member', id: member.id });
        } catch (error) { feedback('agency-feedback', error.message); }
      }));
    }
    return actions;
  }

  function renderAgency(data) {
    agency = data;
    bulkForm.elements.action.options[2].disabled = !agency;
    byId('agency-membership').hidden = !data;
    if (!data) return;
    byId('agency-description').textContent = data.name + ' · ' + roleLabel(data.role);
    const several = data.branches.length > 1;
    // Branches: name, trading name, FFC number, address, phone and managers.
    byId('agency-branches').replaceChildren(...data.branches.map(branch => {
      const managers = data.members.filter(row => branch.managerIds.includes(row.id)).map(row => row.name);
      const details = [branch.tradingName && 'Trading as ' + branch.tradingName, branch.ffcNumber && (/^ffc\b/i.test(branch.ffcNumber) ? branch.ffcNumber : 'FFC ' + branch.ffcNumber),
        branch.address, branch.phone, managers.length && 'Managers: ' + managers.join(', ')].filter(Boolean).join(' · ');
      const actions = [];
      if (branch.canEdit) actions.push(button('Edit branch', () => editBranch(branch)));
      if (data.canCreateBranch && several) {
        actions.push(button('Remove branch', () => {
          if (confirm('Remove the branch ' + branch.name + '?')) agencyAction({ action: 'remove-branch', id: branch.id });
        }));
      }
      return rosterRow(branch.name, details || 'No details yet', actions);
    }));
    if (branchForm.hidden) byId('agency-branch-new').hidden = !data.canCreateBranch;
    // Invites: roles below the inviter's own, in branches they can reach.
    inviteForm.hidden = !data.inviteRoles.length;
    choices(inviteForm.elements.role, data.inviteRoles.map(role => [role, roleLabel(role)]), data.inviteRoles.includes('agent') ? 'agent' : data.inviteRoles[0]);
    choices(inviteForm.elements.branchId, branchOptions(data.inviteBranches));
    byId('agency-invite-branch').hidden = data.inviteBranches.length < 2;
    inviteForm.querySelector('button[type="submit"]').textContent = data.emailInvitations ? 'Send invitation' : 'Create invite link';
    // Teams belong to a branch; their members come from that branch.
    teamForm.hidden = !data.teamBranches.length;
    if (!teamForm.dataset.id) choices(teamForm.elements.branchId, branchOptions(data.teamBranches));
    byId('agency-team-branch').hidden = data.teamBranches.length < 2 && !several;
    teamMembers(teamForm.elements.branchId.value);
    byId('agency-members').replaceChildren(...data.members.map(member => rosterRow(member.name,
      [roleLabel(member.role), several && branchName(member.branchId), member.email, lastActive(member)].filter(Boolean).join(' · '),
      [...(hasSections('member', member) ? [button('Details', () => openMember(member))] : []), ...memberControls(member)])));
    mountSections(byId('agency-sections'), 'agency', { id: 'agency' }, data);
    byId('agency-invites').replaceChildren(...data.invites.map(row => {
      const actions = row.canRevoke ? [
        button(data.emailInvitations ? 'Resend email' : 'Renew link', () => invite(row.email, row.role, true, row.branchId)),
        button('Revoke invite', () => agencyAction({ action: 'revoke-invite', email: row.email }))
      ] : [];
      return rosterRow(row.email, 'Pending ' + roleLabel(row.role).toLowerCase() + ' invite' + (several ? ' · ' + branchName(row.branchId) : ''), actions);
    }));
    byId('agency-teams').replaceChildren(...data.teams.map(team => {
      const actions = team.canEdit ? [
        button('Edit team', () => {
          teamForm.dataset.id = team.id;
          teamForm.elements.name.value = team.name;
          choices(teamForm.elements.branchId, branchOptions(data.teamBranches.includes(team.branchId) ? data.teamBranches : [team.branchId]), team.branchId);
          choices(teamForm.elements.members, data.members.filter(row => row.branchId === team.branchId).map(row => [row.id, row.name]), team.memberIds);
          byId('agency-team-reset').hidden = false;
          teamForm.elements.name.focus();
        }),
        button('Remove team', () => {
          if (confirm('Remove the team ' + team.name + '?')) agencyAction({ action: 'remove-team', id: team.id });
        })
      ] : [];
      const names = data.members.filter(row => team.memberIds.includes(row.id)).map(row => row.name).join(', ');
      return rosterRow(team.name, [several && branchName(team.branchId), names || 'No members'].filter(Boolean).join(' · '), actions);
    }));
  }

  function loadAgency(force = false) {
    if (!session) return Promise.resolve();
    if (rosterRequest && !force) return rosterRequest;
    const request = ++agencyRequest;
    const pending = (async () => {
      try {
        const result = await api('agency');
        if (request === agencyRequest) renderAgency(result.agency);
      } catch (error) {
        if (request === agencyRequest) feedback('agency-feedback', error.message);
      } finally {
        if (request === agencyRequest) rosterRequest = undefined;
      }
    })();
    rosterRequest = pending;
    return pending;
  }

  byId('agency-switch').addEventListener('change', async event => {
    const control = event.target;
    control.disabled = true;
    try {
      await api('session/workspace', { method: 'POST', data: { id: control.value } });
      restartSession({ notifyTabs: true });
    } catch (error) {
      feedback('agency-feedback', error.message);
      control.value = session.workspace.id;
      control.disabled = false;
    }
  });
  byId('agency-create').addEventListener('submit', event => {
    event.preventDefault();
    agencyAction({ action: 'create', name: new FormData(event.target).get('name') });
  });
  inviteForm.addEventListener('submit', event => {
    event.preventDefault();
    invite(inviteForm.elements.email.value, inviteForm.elements.role.value);
  });
  teamForm.addEventListener('submit', async event => {
    event.preventDefault();
    const data = new FormData(teamForm);
    if (await agencyAction({ action: 'save-team', id: teamForm.dataset.id, name: data.get('name'), branchId: data.get('branchId'), memberIds: data.getAll('members') })) resetTeam();
  });
  byId('agency-team-reset').addEventListener('click', resetTeam);
  teamForm.elements.branchId.addEventListener('change', () => teamMembers(teamForm.elements.branchId.value));
  byId('agency-branch-new').addEventListener('click', () => editBranch(null));
  byId('agency-branch-reset').addEventListener('click', resetBranch);
  branchForm.addEventListener('submit', async event => {
    event.preventDefault();
    const data = new FormData(branchForm);
    const values = Object.fromEntries(['name', 'tradingName', 'ffcNumber', 'address', 'phone'].map(key => [key, data.get(key)]));
    if (await agencyAction({ action: 'save-branch', id: branchForm.dataset.id, ...values, ...(branchForm.dataset.id ? { managerIds: data.getAll('managerIds') } : {}) })) resetBranch();
  });

  return {
    setSession(value) {
      session = value?.mode === 'pilot' ? value : null;
      byId('agency-nav').hidden = !session;
      bulkForm.elements.action.options[2].disabled = true;
      byId('whatsapp-setup').dataset.manager = String(may('channel.settings'));
      selectButton.hidden = !may('contact.assign');
      byId('people-export').hidden = !may('contact.export');
      byId('people-import').hidden = !may('contact.import');
      byId('history-download').hidden = !may('activity.export');
      if (!session) return;
      choices(byId('agency-switch'), session.workspaces.map(row => [row.id, row.name]), session.workspace.id);
      byId('agency-description').textContent = session.workspace.name;
      byId('agency-create').hidden = session.workspace.kind !== 'personal';
    },
    navigate(pageName, id) {
      const entering = currentPage !== pageName;
      currentPage = pageName;
      if (pageName !== 'people' || !id) profile.leave();
      if (pageName === 'people') {
        const roster = session?.workspace.kind === 'agency' && (entering || !agency) ? loadAgency() : undefined;
        if (entering) loadPeople(page);
        if (id) profile.load(id, async () => {
          const [record] = await Promise.all([api('people/' + id), roster]);
          return record;
        }, renderPerson);
      }
      if (pageName === 'agency' && entering) loadAgency();
    }
  };
}
