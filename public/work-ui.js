import { button, choices, feedback, node, pager, relatedLink, showing, values } from './crm.js';
import { contactChoices, contactPicker } from './contact-picker.js';
import { clearSections, mountSections } from './record-sections.js';

const byId = id => document.getElementById(id);
const money = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const wholeMoney = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 });
const dateTime = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const tasks = ['Follow-up', 'Call', 'Viewing', 'Document review'];
const outcomes = ['Open', 'Won', 'Lost', 'Archived'];
const goalMetrics = [['worked', 'First human responses'], ['viewings', 'Completed viewings'], ['won', 'Won deals']];
// Whole rands read cleaner; show cents only when there are some.
const formatMoney = cents => (Number(cents) % 100 === 0 ? wholeMoney : money).format(cents / 100);
const options = rows => rows.map(row => [row.id, row.name]);
const timestamp = value => value && Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : '';
// Task due dates read like the rest of the app (07 Dec), with the year when it isn't this year.
const dueFormat = new Intl.DateTimeFormat('en-ZA', { day: '2-digit', month: 'short', timeZone: 'UTC' });
const dueYearFormat = new Intl.DateTimeFormat('en-ZA', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const localDay = (offset = 0) => { const day = new Date(); day.setDate(day.getDate() + offset); return day.toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' }); };
const dueDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') ? (value.slice(0, 4) === localDay().slice(0, 4) ? dueFormat : dueYearFormat).format(new Date(value + 'T00:00:00Z')) : value;

function actionLabel(text) {
  const control = node('button', text, 'sylon-btn button primary');
  control.type = 'submit';
  return control;
}

function field(label, name, config, value) {
  const wrapper = node('label', label, 'field');
  const control = node(config.options ? 'select' : config.type === 'textarea' ? 'textarea' : 'input');
  control.name = name;
  if (control.tagName === 'INPUT') control.type = config.type ?? 'text';
  if (config.options) {
    control.multiple = Boolean(config.multiple);
    if (control.multiple) control.size = 4;
    choices(control, config.options.map(item => Array.isArray(item) ? item : [item, item]), value ?? '');
  } else control.value = value ?? '';
  for (const attribute of ['required', 'maxLength', 'min', 'max', 'step', 'rows', 'placeholder']) {
    if (config[attribute] !== undefined) control[attribute] = config[attribute];
  }
  if (config.type === 'textarea') wrapper.classList.add('crm-wide');
  wrapper.append(control);
  return wrapper;
}

function rowLink(title, detail, page, id) {
  const li = node('li', '', 'work-record');
  const link = relatedLink('', page, id);
  link.className = 'record';
  const main = node('span', '', 'record-main');
  main.append(node('strong', title, 'record-title'));
  if (detail) main.append(node('span', detail, 'record-detail'));
  link.append(main);
  li.append(link);
  return li;
}

function reportPanel(title, rows, empty = 'No activity in this period.') {
  const panel = node('section', '', 'panel');
  const head = node('div', '', 'panel-heading');
  head.append(node('h2', title));
  panel.append(head);
  if (!rows.length) panel.append(node('p', empty, 'empty'));
  else {
    const list = node('ul', '', 'records');
    list.append(...rows);
    panel.append(list);
  }
  return panel;
}

function saveBlob(data, filename) {
  const link = node('a');
  const url = URL.createObjectURL(data);
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function sourceWorkLinks(data) {
  return [
    ...(data.tasks ?? []).map(row => relatedLink(row.title, 'tasks', row.id)),
    ...(data.deals ?? []).map(row => relatedLink(row.title + ' · ' + row.stage, 'deals', row.id)),
    ...(data.appointments ?? []).map(row => relatedLink(row.title + ' · ' + dueDay(row.date), 'agenda', row.id))
  ];
}

export function setupWork({ api, filters, getWorkspace, changed, openAppointment }) {
  const dialog = byId('work-editor');
  const form = byId('work-form');
  const fields = byId('work-fields');
  const actions = byId('work-actions');
  const links = byId('work-links');
  const dealFilters = byId('deal-filters');
  const listForm = byId('saved-filters');
  const reportForm = byId('report-filters');
  let currentPage;
  let session;
  let activeRequest = 0;
  let editorRequest = 0;
  let waiting = false;
  let pipelines = [];
  let members = [];
  let action;
  let attempt;
  let noticeTimer;
  let listQuery = '';
  let listSet = [];
  let pinned = [];
  let listIndex = -1;
  let listScroll;
  let reportQuery = '';
  let reportRecordsRequest = 0;
  const reportDialog = byId('report-records');
  byId('report-records-close').addEventListener('click', () => reportDialog.close());
  let dealQuery = '';
  // What this member may do (F6): the session lists each action with its scope.
  const may = (action, atLeast) => SylonUI.can(session, action, atLeast);
  const today = () => getWorkspace()?.overview?.today ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).format();
  const people = row => contactChoices([['', 'No contact']], row.contactId, { [row.contactId]: row.contactName });
  const listings = () => [['', 'No listing'], ...(getWorkspace()?.listings ?? []).map(row => [row.id, row.title])];
  // Only people this member may hand work to (F6); leaving work unassigned is for agency-wide managers.
  const owners = () => [...(may('work.assign', 'agency') ? [['', 'Unassigned']] : []), ...options(members.filter(row => row.assignable !== false))];
  const actorName = id => members.find(row => row.id === id)?.name ?? (id === 'local' ? 'You' : id ? 'Former agent' : 'Unassigned');

  // Naming the owner on every row says nothing to someone who works alone.
  const owner = id => members.length > 1 ? actorName(id) : '';

  // Links to the records around this one share a row; anything else said about it keeps its own line.
  function contextRows(items) {
    const linked = items.filter(item => item.tagName === 'A');
    const row = node('div', '', 'crm-actions');
    row.append(...linked);
    return [...(linked.length ? [row] : []), ...items.filter(item => item.tagName !== 'A')];
  }

  // Rarely used fields wait under one heading, open when one of them already holds something.
  function layOut(specs) {
    const made = specs.map(([label, name, config, value]) => field(label, name, config, value));
    const folded = made.filter((_, index) => specs[index][2].folded);
    if (!folded.length) return made;
    const more = node('details', '', 'workspace-disclosure crm-wide');
    const inside = node('div', '', 'crm-fields');
    inside.append(...folded);
    more.append(node('summary', 'More deal details'), inside);
    more.open = specs.some(([, , config, value]) => config.folded && config.holds?.(value));
    more.addEventListener('invalid', () => { more.open = true; }, true);
    return [...made.filter(control => !folded.includes(control)), more];
  }

  function open(title, specs, save, controls = [], context = [], below = []) {
    if (waiting && dialog.open) return;
    action = save;
    attempt = undefined;
    byId('work-title').textContent = title;
    feedback('work-error');
    feedback('work-success');
    fields.replaceChildren(...layOut(specs));
    // Contacts are searched: an agency can have tens of thousands.
    for (const name of ['contactId', 'participantIds']) {
      const control = form.elements.namedItem(name);
      if (control instanceof HTMLSelectElement) contactPicker(control, api);
    }
    // Save stays in view at the foot of the sheet; the other actions sit just above it.
    actions.replaceChildren(...(save ? [actionLabel('Save')] : []));
    byId('work-more').replaceChildren(...controls);
    // A member who can view but not change this (read-only) sees the details without inputs to edit.
    if (!save) for (const control of fields.querySelectorAll('input, select, textarea')) control.disabled = true;
    links.replaceChildren(...contextRows(context));
    byId('work-extra').replaceChildren(...below);
    clearSections(byId('work-sections'));
    if (!dialog.open) dialog.showModal();
    form.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled])')?.focus();
  }

  async function submit(path, method, data, version) {
    const signature = JSON.stringify([path, method, data, version]);
    if (attempt?.signature !== signature) attempt = { signature, key: crypto.randomUUID() };
    return api(path, { method, data, version, key: attempt.key });
  }

  async function perform(save, trigger) {
    if (waiting) return;
    const done = trigger && SylonUI.beginButton(trigger);
    waiting = true;
    feedback('work-error');
    const origin = location.hash;
    const active = [...form.elements].filter(control => !control.disabled && control !== trigger);
    for (const control of active) control.disabled = true;
    try {
      const result = await save();
      await done?.('Changes saved.');
      if (location.hash === origin) dialog.close();
      await changed();
      if (location.hash !== origin) return;
      if (result?.page) {
        const target = '#' + result.page + (result.id ? '/' + result.id : '');
        if (target === origin) await openExisting(result.page, result.id, result.message);
        else location.hash = target;
      } else {
        // The saved record closed: drop it from the address so its link opens it again.
        if (/^#(?:tasks|deals)\//.test(location.hash)) history.replaceState(null, '', '#' + currentPage);
        await loadCurrent();
      }
    } catch (error) { feedback('work-error', error.message); }
    finally { done?.(); waiting = false; for (const control of active) control.disabled = false; }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!action) return;
    const data = new FormData(form);
    const body = Object.fromEntries(data);
    if (form.elements.participantIds) body.participantIds = data.getAll('participantIds');
    perform(() => action(body), event.submitter);
  });
  function dismissEditor() {
    if (waiting) return;
    dialog.close();
    if (/^#(?:tasks|deals)\//.test(location.hash)) history.replaceState(null, '', '#' + currentPage);
  }
  byId('work-close').addEventListener('click', dismissEditor);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismissEditor();
  });

  function common(row) {
    const result = [
      ['Title', 'title', { required: true, maxLength: 120 }, row.title],
      ['Contact', 'contactId', { options: people(row) }, row.contactId],
      ['Listing', 'listingId', { options: listings() }, row.listingId]
    ];
    // Team leaders hand work round their team, managers round their branch or agency; agents keep their own.
    if (may('work.assign', 'team') && members.length) {
      const available = owners();
      if (row.ownerId && !available.some(([id]) => id === row.ownerId)) available.push([row.ownerId, actorName(row.ownerId)]);
      result.push(['Owner', 'ownerId', { options: available }, row.ownerId ?? session?.account?.id]);
    }
    return result;
  }

  function context(row) {
    return [
      ['Open contact', 'people', row.contactId], ['Open lead', 'leads', row.leadId], ['Open conversation', 'inbox', row.threadId],
      ['Open listing', 'listings', row.listingId], ['Open deal', 'deals', row.dealId]
    ].filter(([, , id]) => id).map(([label, page, id]) => relatedLink(label, page, id));
  }

  function openTask(row = {}, related = {}) {
    const completed = Boolean(row.completedAt);
    const specs = completed ? [] : [
      ...common(row), ['Type', 'kind', { options: tasks }, row.kind ?? 'Follow-up'],
      ['Priority', 'priority', { options: ['Normal', 'Urgent'] }, row.priority ?? 'Normal'],
      ['Due date', 'due', { type: 'date', required: true }, row.due || today()],
      ['Repeat', 'repeat', { options: [['', 'Never'], ['Weekly', 'Weekly'], ['Monthly', 'Monthly']] }, row.repeat],
      ['Notes', 'notes', { type: 'textarea', rows: 3, maxLength: 2000 }, row.notes]
    ];
    if (!completed && row.dealId && row.kind === 'Document review') {
      specs.push(['Document name', 'documentLabel', { maxLength: 120 }, row.documentLabel]);
      if (related.documents?.length) specs.push(['Review PDF', 'documentId',
        { options: [['', 'No attached PDF'], ...options(related.documents)] }, row.documentId]);
    }
    const save = completed ? null : async data => {
      const result = await submit('tasks' + (row.id ? '/' + row.id : ''), row.id ? 'PUT' : 'POST',
        { ...data, ...(row.id ? {} : { leadId: row.leadId, threadId: row.threadId, dealId: row.dealId }) }, row.version);
      return row.id ? null : { page: 'tasks', id: result.id };
    };
    const change = (kind, detail = {}) => perform(() => submit('tasks/' + row.id, 'POST', { action: kind, ...detail }, row.version));
    const controls = [];
    if (row.id && !completed) {
      if (row.kind === 'Document review') {
        const decide = outcome => open(outcome === 'Approved' ? 'Approve document review' : 'Request document changes',
          [['Review notes', 'reviewNote', { type: 'textarea', rows: 4, maxLength: 1500 }, '']],
          data => submit('tasks/' + row.id, 'POST', { ...data, action: 'complete', outcome }, row.version),
          [button('Back to review', () => openTask(row, related))], [node('p', row.title, 'form-note')]);
        controls.push(button('Approve review', () => decide('Approved')),
          button('Request changes', () => decide('Changes requested')));
      } else controls.push(button('Mark complete', () => change('complete')));
      controls.push(button('Snooze to date', () => open('Snooze task', [['New due date', 'due', { type: 'date', required: true }, row.due > localDay(1) ? row.due : localDay(1)]],
        data => submit('tasks/' + row.id, 'POST', { action: 'snooze', due: data.due }, row.version), [], context(row))));
    }
    if (completed && !row.nextTaskId) controls.push(button('Reopen', () => change('reopen')));
    const details = [...context(row)];
    const attached = related.documents?.find(document => document.id === row.documentId);
    const documentDealId = related.documentDealId || row.dealId;
    if (attached && documentDealId) {
      const link = node('a', 'Download ' + attached.name);
      link.href = '/api/deals/' + documentDealId + '/documents/' + attached.id;
      details.push(link);
    }
    if (completed) {
      details.push(node('p', row.outcome + ' · ' + timestamp(row.completedAt), 'form-note'));
      if (row.reviewNote) details.push(node('p', row.reviewNote, 'review-note'));
    }
    const editable = may('task.edit');
    open(row.id ? row.title : 'New task', specs, editable ? save : null, editable ? controls : [], details);
  }

  function openDeal(row = {}, related = {}) {
    if (!pipelines.length) return;
    const selected = pipelines.find(item => item.id === row.pipelineId) ?? pipelines[0];
    const specs = [
      ...common(row), ['Pipeline', 'pipelineId', { options: options(pipelines) }, selected.id],
      ['Stage', 'stage', { options: selected.stages }, row.stage ?? selected.stages[0]],
      // A saved deal is often opened to close it; a new one starts open.
      ...(row.id ? [['Outcome', 'outcome', { options: outcomes }, row.outcome ?? 'Open']] : []),
      ['Deal value (R)', 'value', { type: 'number', step: '.01', min: 0, required: true }, (row.value ?? 0) / 100],
      ['Commission (R)', 'commission', { type: 'number', step: '.01', min: 0, required: true }, (row.commission ?? 0) / 100],
      ['Expected close', 'expectedClose', { type: 'date' }, row.expectedClose],
      ['Notes', 'notes', { type: 'textarea', rows: 3, maxLength: 2000 }, row.notes],
      ...(row.id ? [] : [['Outcome', 'outcome', { options: outcomes, folded: true }, 'Open']]),
      ['Document link (HTTPS)', 'documentUrl', { type: 'url', maxLength: 1024, folded: true, holds: Boolean }, row.documentUrl],
      ['Other participants', 'participantIds', { options: contactChoices([], row.participantIds ?? []), multiple: true, folded: true,
        holds: value => value.length > 0 }, row.participantIds ?? []]
    ];
    const controls = row.id ? [
      button('Add follow-up', () => openTask({ dealId: row.id, leadId: row.leadId, contactId: row.contactId, listingId: row.listingId })),
      button('Apply stage checklist', () => perform(async () => {
        await submit('deals/' + row.id, 'POST', { action: 'checklist' }, row.version);
        return { page: 'deals', id: row.id, message: 'Checklist applied.' };
      })),
      button('Add document review', () => openTask({ kind: 'Document review', priority: 'Urgent', dealId: row.id, contactId: row.contactId,
        listingId: row.listingId, ownerId: row.ownerId }, { documents, documentDealId: row.id })),
      button('Book viewing', () => {
        dismissEditor();
        openAppointment({ dealId: row.id, leadId: row.leadId, contactId: row.contactId, listingId: row.listingId, title: ('Viewing · ' + row.title).slice(0, 120) });
      })
    ] : [];
    const activity = (row.history ?? []).slice(-6).reverse().map(entry => node('p', timestamp(entry.at) + ' · ' +
      (entry.stage ? 'Stage → ' + entry.stage : entry.outcome ? 'Outcome → ' + entry.outcome : 'Stage checklist applied'), 'form-note'));
    let documentLink;
    if (row.documentUrl) {
      documentLink = node('a', 'Open deal document');
      documentLink.href = row.documentUrl;
      documentLink.target = '_blank';
      documentLink.rel = 'noopener noreferrer';
    }
    const files = [];
    const documents = [...(related.documents ?? [])];
    function reviewDocument(document) {
      openTask({ title: ('Review ' + document.name).slice(0, 120), kind: 'Document review', priority: 'Urgent',
        dealId: row.id, contactId: row.contactId, listingId: row.listingId, ownerId: row.ownerId, documentId: document.id },
      { documents, documentDealId: row.id });
    }
    function documentRow(document) {
      const item = node('li', '', 'deal-review-row');
      const link = node('a', document.name);
      link.href = '/api/deals/' + row.id + '/documents/' + document.id;
      const review = button('Assign review', () => reviewDocument(document));
      review.setAttribute('aria-label', 'Assign review for ' + document.name);
      item.append(link, review);
      return item;
    }
    if (row.id) {
      const section = node('section', '', 'deal-review-section');
      const list = node('ul', '', 'records');
      list.append(...documents.map(documentRow));
      const empty = node('p', 'No PDFs attached yet.', 'form-note');
      empty.hidden = Boolean(documents.length);
      const upload = node('input');
      upload.type = 'file';
      upload.accept = 'application/pdf,.pdf';
      upload.hidden = true;
      const add = button('Upload PDF', () => upload.click());
      const uploadStatus = node('p', '', 'form-note');
      uploadStatus.hidden = true;
      uploadStatus.setAttribute('role', 'status');
      let uploadAttempt;
      upload.addEventListener('change', async () => {
        const file = upload.files[0];
        if (!file || add.disabled || waiting) return;
        if (file.size > 2 * 1024 * 1024) {
          // Said beside the button, which sits below the form and its Save bar.
          uploadStatus.hidden = false;
          uploadStatus.className = 'notice';
          uploadStatus.textContent = 'Choose a PDF up to 2 MB.';
          upload.value = '';
          return;
        }
        waiting = true;
        add.disabled = true;
        uploadStatus.hidden = false;
        uploadStatus.className = 'form-note';
        uploadStatus.textContent = 'Uploading PDF…';
        try {
          const content = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = () => reject(new Error('Could not read the PDF.'));
            reader.readAsDataURL(file);
          });
          const signature = file.name + ':' + content;
          if (uploadAttempt?.signature !== signature) uploadAttempt = { signature, key: crypto.randomUUID() };
          const result = await api('deals/' + row.id + '/documents', {
            method: 'POST', key: uploadAttempt.key, data: { name: file.name, content }
          });
          uploadAttempt = undefined;
          if (!documents.some(document => document.id === result.document.id)) {
            documents.push(result.document);
            list.append(documentRow(result.document));
          }
          empty.hidden = true;
          uploadStatus.textContent = 'PDF uploaded.';
        } catch (error) {
          uploadStatus.className = 'notice';
          uploadStatus.textContent = error.message;
        }
        finally { waiting = false; add.disabled = false; upload.value = ''; }
      });
      section.append(node('h3', 'Deal documents'), empty, list, add, upload, uploadStatus);
      files.push(section);
      const reviews = (related.reviews ?? []).map(review => {
        const item = node('li', '', 'deal-review-row');
        const record = node('div', '', 'record-main');
        const file = documents.find(document => document.id === review.documentId);
        const title = review.id ? relatedLink(review.title, 'tasks', review.id) : node('strong', review.title);
        record.append(title, node('span', [actorName(review.ownerId), review.completedAt ? review.outcome : 'Due ' + dueDay(review.due), file?.name]
          .filter(Boolean).join(' · '), 'record-detail'));
        if (review.note) record.append(node('span', review.note, 'record-detail review-note'));
        item.append(record);
        return item;
      });
      if (reviews.length) {
        const reviewSection = node('section', '', 'deal-review-section');
        const reviewList = node('ul', '', 'records');
        reviewList.append(...reviews);
        reviewSection.append(node('h3', 'Document reviews'), reviewList);
        files.push(reviewSection);
      }
      if (related.documentActivity?.length) {
        const audit = node('details', '', 'deal-review-section');
        audit.append(node('summary', 'Document activity'));
        for (const entry of related.documentActivity) {
          const file = documents.find(document => document.id === entry.documentId);
          audit.append(node('p', [entry.action === 'uploaded' ? 'Uploaded' : 'Downloaded', file?.name, actorName(entry.actorId), timestamp(entry.at)]
            .filter(Boolean).join(' · '), 'form-note'));
        }
        files.push(audit);
      }
    }
    const editable = may('deal.edit');
    if (!editable) for (const control of files.flatMap(item => [...item.querySelectorAll?.('button') ?? []])) control.hidden = true;
    open(row.id ? row.title : 'New deal', specs, !editable ? null : async data => {
      const result = await submit('deals' + (row.id ? '/' + row.id : ''), row.id ? 'PUT' : 'POST',
        { ...data, ...(row.id ? {} : { leadId: row.leadId }), value: Math.round(Number(data.value) * 100), commission: Math.round(Number(data.commission) * 100) }, row.version);
      return row.id ? null : { page: 'deals', id: result.id };
    }, editable ? controls : [], [...context(row), ...sourceWorkLinks({ ...related, tasks: related.tasks?.filter(task => task.kind !== 'Document review') }),
      ...(documentLink ? [documentLink] : [])], [...files, ...activity]);
    // A field this person may not change stays readable and is sent back as it is, with the reason under it.
    const locked = editable && related.locks?.commission;
    if (locked) {
      const input = form.elements.namedItem('commission');
      input.readOnly = true;
      input.after(node('span', locked, 'field-hint'));
    }
    if (row.id) mountSections(byId('work-sections'), 'deal', row, related);
    form.elements.pipelineId?.addEventListener('change', event => {
      const pipeline = pipelines.find(item => item.id === event.target.value);
      choices(form.elements.stage, pipeline.stages.map(stage => [stage, stage]), pipeline.stages[0]);
    });
  }

  async function openExisting(page, id, message) {
    const request = ++editorRequest;
    try {
      const data = await api(page + '/' + id);
      if (request !== editorRequest || location.hash !== '#' + page + '/' + id) return;
      members = data.members;
      if (page === 'tasks') openTask(data.row, data);
      else { pipelines = data.pipelines; openDeal(data.row, data); }
      if (message) {
        feedback('work-success', message);
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => feedback('work-success'), 3500);
      }
    } catch (error) {
      if (request === editorRequest) byId(page === 'tasks' ? 'task-summary' : 'deal-summary').textContent = error.message;
    }
  }

  const taskPages = pager(byId('task-rows'), 150, () => loadTasks());
  const dealPages = pager(byId('deal-board'), 200, () => loadDeals());
  const listPages = pager(byId('list-rows'), 150, () => loadLists());

  // Remembered task filters (F7): open or completed, and whose.
  let tasksRestored = false;
  async function restoreTasks() {
    if (tasksRestored || !filters) return;
    await filters.load();
    tasksRestored = true;
    const saved = filters.get('tasks');
    byId('task-filter').value = saved.status ?? 'open';
    filters.fill(byId('task-agent'), saved.agent);
  }

  async function loadTasks() {
    const request = ++activeRequest;
    const summary = byId('task-summary');
    summary.textContent = 'Loading tasks…';
    try {
      await restoreTasks();
      const status = byId('task-filter').value;
      const owner = byId('task-agent').value;
      const data = await api('tasks?' + new URLSearchParams({ status, limit: taskPages.limit(status), ...(owner ? { owner } : {}) }));
      if (request !== activeRequest) return;
      members = data.members;
      const forAgent = owner ? ' for ' + filters.name(owner) : '';
      summary.textContent = data.total ? data.total + (data.total === 1 ? ' task' : ' tasks') + forAgent + showing(data.total, data.rows.length) : status === 'open' && !owner ? 'No open tasks. Choose New task to add one.' : 'No tasks in this view' + forAgent + '.';
      taskPages.update(data.rows.length, data.total);
      byId('task-rows').replaceChildren(...data.rows.map(row => rowLink(row.title,
        [row.completedAt ? row.outcome : row.due ? row.due < data.today ? 'Overdue ' + dueDay(row.due) : 'Due ' + dueDay(row.due) : 'Set due date', row.priority, row.kind, owner(row.ownerId), row.contactName].filter(Boolean).join(' · '),
        'tasks', row.id)));
    } catch (error) { if (request === activeRequest) summary.textContent = error.message; }
  }

  async function loadDeals() {
    const request = ++activeRequest;
    const summary = byId('deal-summary');
    summary.hidden = false;
    summary.textContent = 'Loading deals…';
    try {
      const result = await api('deals?' + dealQuery + (dealQuery ? '&' : '') + 'limit=' + dealPages.limit(dealQuery));
      if (request !== activeRequest) return;
      dealPages.update(result.rows.length, result.total);
      pipelines = result.pipelines;
      members = result.members;
      const params = new URLSearchParams(dealQuery);
      const selected = pipelines.find(row => row.id === params.get('pipeline'));
      choices(dealFilters.elements.pipeline, [['', 'All pipelines'], ...options(pipelines)], selected?.id ?? '');
      // Only people within reach (F7): the server refuses anyone else.
      await filters?.load();
      const reach = filters?.agents().length ? filters.agents() : members;
      choices(dealFilters.elements.owner, [['', 'All visible agents'], ...options(reach)], params.get('owner') ?? '');
      dealFilters.elements.owner.closest('.field').hidden = reach.length < 2;
      const stages = [...new Set((selected ? [selected] : pipelines).flatMap(row => row.stages))];
      choices(dealFilters.elements.stage, [['', 'All stages'], ...stages.map(stage => [stage, stage])], params.get('stage') ?? '');
      const stageFilter = params.get('stage');
      const sections = [];
      for (const pipeline of selected ? [selected] : pipelines) {
        const deals = result.rows.filter(row => row.pipelineId === pipeline.id);
        if (!deals.length) continue;
        const panel = node('section', '', 'panel deal-pipeline');
        const head = node('div', '', 'panel-heading');
        head.append(node('h2', pipeline.name), node('span', deals.length + (deals.length === 1 ? ' deal' : ' deals'), 'panel-meta'));
        panel.append(head);
        for (const stage of pipeline.stages) {
          if (stageFilter && stageFilter !== stage) continue;
          const inStage = deals.filter(row => row.stage === stage);
          if (!inStage.length) continue;
          const group = node('div', '', 'deal-stage-group');
          group.append(node('h3', stage), node('span', String(inStage.length), 'panel-meta'));
          const list = node('ul', '', 'records');
          list.append(...inStage.map(row => rowLink(row.title,
            [row.contactName, formatMoney(row.value), row.outcome !== 'Open' ? row.outcome : '', ...(row.cardLines ?? [])].filter(Boolean).join(' · '), 'deals', row.id)));
          group.append(list);
          panel.append(group);
        }
        sections.push(panel);
      }
      byId('deal-board').replaceChildren(...sections);
      // A new workspace has no filters to blame: say how to start instead.
      const filtered = [...params].some(([key, value]) => value && !(key === 'outcome' && value === 'Open'));
      summary.textContent = result.rows.length ? result.total + (result.total === 1 ? ' deal' : ' deals') + showing(result.total, result.rows.length) : filtered ? 'No deals match these filters.' : 'No open deals. Choose New deal to add one. Won and lost deals are under Deal filters and tools.';
      summary.hidden = result.total <= result.rows.length && result.rows.length > 0;
    } catch (error) { if (request === activeRequest) summary.textContent = error.message; }
  }

  async function loadLists() {
    const request = ++activeRequest;
    const summary = byId('list-summary');
    summary.textContent = 'Loading contacts…';
    try {
      const data = await api('follow-up?' + listQuery + (listQuery ? '&' : '') + 'limit=' + listPages.limit(listQuery));
      if (request !== activeRequest) return;
      const selected = new URLSearchParams(listQuery).get('list') ?? '';
      pinned = data.pinned;
      const ordered = [...data.lists].sort((a, b) => Number(pinned.includes(b.id)) - Number(pinned.includes(a.id)));
      choices(listForm.elements.list, [['', 'Custom filters'], ...ordered.map(row => [row.id, (pinned.includes(row.id) ? 'Pinned · ' : '') + row.name])], selected);
      byId('list-pin').hidden = !selected;
      byId('list-pin').textContent = pinned.includes(selected) ? 'Unpin list' : 'Pin list';
      choices(listForm.elements.owner, [['', 'Any owner'], ['unassigned', 'Unassigned'], ...options(data.members)], data.filters.owner);
      for (const [name, value] of Object.entries(data.filters)) if (listForm.elements[name]) listForm.elements[name].value = value;
      listSet = data.rows;
      summary.textContent = data.count ? data.count + (data.count === 1 ? ' contact' : ' contacts') + showing(data.count, data.rows.length) : 'No contacts match these filters.';
      listPages.update(data.rows.length, data.count);
      byId('list-rows').replaceChildren(...data.rows.map((row, index) => {
        const item = rowLink(row.name, [row.stage, row.source, timestamp(row.lastContact)].filter(Boolean).join(' · '), 'people', row.id);
        item.querySelector('a').addEventListener('click', () => { listIndex = index; listScroll = window.scrollY; });
        return item;
      }));
      if (listScroll !== undefined) window.scrollTo({ top: listScroll });
    } catch (error) { if (request === activeRequest) summary.textContent = error.message; }
  }

  async function loadReports() {
    const request = ++activeRequest;
    const summary = byId('report-summary');
    summary.textContent = 'Loading reports…';
    try {
      const data = await api('reports?' + reportQuery);
      if (request !== activeRequest) return;
      members = data.members;
      const params = new URLSearchParams(reportQuery);
      choices(reportForm.elements.team, [['', 'All visible teams'], ...options(data.teams)], params.get('team') ?? '');
      const people = new Map(options(members));
      for (const id of data.filters.owners) if (!people.has(id)) people.set(id, actorName(id));
      choices(reportForm.elements.owner, [['', 'All visible agents'], ['unassigned', 'Unassigned'], ...people], params.get('owner') ?? '');
      choices(reportForm.elements.source, [['', 'All sources'], ...data.filters.sources.map(value => [value, value])], params.get('source') ?? '');
      choices(reportForm.elements.stage, [['', 'All stages'], ...data.filters.stages.map(value => [value, value])], params.get('stage') ?? '');
      reportForm.elements.from.value = data.period.from;
      reportForm.elements.to.value = data.period.to;
      const { totals } = data;
      const statistics = [
        ['Enquiries received', totals.leads], ['Enquiries answered', totals.answered], ['Unanswered', totals.leads - totals.answered],
        ['Median first response', totals.median == null ? 'No responses yet' : Math.round(totals.median) + ' min'],
        ['Completed viewings', totals.viewings, 'viewings'], ['Won deals', totals.won, 'won'],
        ['Lead-to-win conversion', totals.leads ? Math.round(totals.converted / totals.leads * 100) + '%' : 'No enquiries yet'],
        ['Won commission', formatMoney(totals.commission)], ['Projected deal value', formatMoney(totals.projectedValue)]
      ];
      byId('report-stats').replaceChildren(...statistics.map(([label, amount, metric]) => {
        const panel = node('div', '', 'work-stat');
        panel.append(node('strong', String(amount)), node('p', label, 'form-note'));
        if (metric && amount) {
          const view = button('View records', () => openReportRecords(label, { metric }));
          view.setAttribute('aria-label', 'View records for ' + label.toLowerCase());
          panel.append(view);
        }
        return panel;
      }));
      const textRow = (title, note) => {
        const item = node('li');
        const content = node('div', '', 'record');
        content.append(node('strong', title), node('span', note, 'record-detail'));
        item.append(content);
        return item;
      };
      const details = byId('report-details');
      const expanded = details.querySelector('details')?.open ?? false;
      const records = node('details', '', 'workspace-disclosure tools-panel panel report-records');
      records.open = expanded;
      const breakdown = node('div', '', 'work-report-grid');
      records.append(node('summary', 'Record breakdown and goals'), breakdown);
      details.replaceChildren(
        reportPanel('Lead sources', data.sources.map(row => groupRow(row.name, row.leads + (row.leads === 1 ? ' enquiry · ' : ' enquiries · ') + row.answered + ' answered · ' + row.won + ' converted', 'source', row.name))),
        reportPanel('Agent activity', data.agents.map(row => groupRow(actorName(row.id),
          row.leads + ' received · ' + row.answered + ' responded · ' + row.viewings + ' completed · ' + row.won + ' won', 'owner', row.id || 'unassigned'))),
        records
      );
      const responses = textRow('First human responses', totals.responses + ' in this period');
      if (totals.responses) responses.firstElementChild.append(button('View qualifying responses', () => openReportRecords('First human responses', { metric: 'worked' })));
      breakdown.append(
        reportPanel('Additional activity', [responses, textRow('Automated replies', String(totals.automated)), textRow('Two-way enquiries', String(totals.twoWay)), textRow('Projected closings', String(totals.projected))]),
        reportPanel('Enquiries' + showing(data.counts?.leads ?? 0, data.leads.length), data.leads.map(row => rowLink(row.name, [row.source, owner(row.ownerId),
          row.firstHuman ? 'Human response' : 'Waiting for a human response', row.automated ? 'Automated reply' : '', row.reply ? 'Two-way contact' : ''].filter(Boolean).join(' · '), 'leads', row.id))),
        reportPanel('Deals' + showing(data.counts?.deals ?? 0, data.deals.length), data.deals.map(row => rowLink(row.title,
          [row.outcome, row.stage, row.daysInStage == null ? '' : row.daysInStage + (row.daysInStage === 1 ? ' day in stage' : ' days in stage')].filter(Boolean).join(' · '),
          'deals', row.id))),
        reportPanel('Viewings and follow-ups' + showing(data.counts?.appointments ?? 0, data.appointments.length), data.appointments.map(row => rowLink(row.title, dueDay(row.date) + ' · ' + row.status, 'agenda', row.id))),
        reportPanel('Goals', data.goals.map(row => {
          const title = (goalMetrics.find(([id]) => id === row.metric)?.[1] ?? row.metric) + ' · ' + (row.ownerId ? actorName(row.ownerId) : 'Agency');
          const item = textRow(title, row.actual + ' of ' + row.target + ' · ' + dueDay(row.from) + ' to ' + dueDay(row.to));
          const progress = node('progress');
          progress.max = row.target;
          progress.value = Math.min(row.actual, row.target);
          progress.setAttribute('aria-label', title + ' goal progress');
          item.firstElementChild.append(progress);
          if (row.actual) item.firstElementChild.append(button('View qualifying records', () => openReportRecords(title, { goal: row.id })));
          return item;
        }))
      );
      summary.textContent = dueDay(data.period.from) + ' to ' + dueDay(data.period.to);
    } catch (error) { if (request === activeRequest) summary.textContent = error.message; }
  }

  function groupRow(title, detail, filter, value) {
    const item = node('li');
    const control = button('', () => {
      const params = new URLSearchParams(reportQuery);
      params.set(filter, value);
      reportQuery = params.toString();
      loadReports();
      byId('reports-title').focus();
    });
    control.className = 'record report-group';
    control.append(node('strong', title), node('span', detail, 'record-detail'));
    item.append(control);
    return item;
  }

  async function openReportRecords(title, filters) {
    const request = ++reportRecordsRequest;
    const summary = byId('report-records-status');
    const list = byId('report-records-list');
    const params = new URLSearchParams(reportQuery);
    for (const [name, value] of Object.entries(filters)) params.set(name, value);
    byId('report-records-title').textContent = title;
    list.replaceChildren();
    summary.textContent = 'Loading qualifying records…';
    reportDialog.showModal();
    try {
      const data = await api('reports?' + params);
      if (!reportDialog.open || request !== reportRecordsRequest) return;
      const source = filters.goal ? data.goals.find(goal => goal.id === filters.goal) : data;
      const rows = source.qualifying;
      const total = source.qualifyingTotal ?? rows.length;
      summary.textContent = total ? total + (total === 1 ? ' record' : ' records') + showing(total, rows.length) : 'No records qualify.';
      list.replaceChildren(...rows.map(row => {
        const item = rowLink(row.label, [row.at.length === 10 ? dueDay(row.at) : timestamp(row.at), owner(row.ownerId)].filter(Boolean).join(' · '), row.page, row.id);
        item.firstElementChild.addEventListener('click', () => reportDialog.close());
        return item;
      }));
    } catch (error) { if (reportDialog.open && request === reportRecordsRequest) summary.textContent = error.message; }
  }

  async function loadRecommendations() {
    try {
      const { rows: suggested, open = 0 } = await api('recommendations');
      if (currentPage !== 'leads') return;
      // A short queue needs no shortlist of itself; what you prioritised yourself still shows.
      const rows = (open > 5 ? suggested : suggested.filter(row => row.manual)).slice(0, 3);
      byId('recommended-leads').hidden = !rows.length;
      byId('recommendation-list').replaceChildren(...rows.map(row => {
        const due = timestamp(row.responseDueAt);
        const item = rowLink(row.name, row.reason + (due ? ' · Response due ' + due : ''), 'leads', row.id);
        const dismiss = button('×', async () => {
          try { await api('recommendations/' + row.id, { method: 'POST', data: { action: 'dismiss' } }); await loadRecommendations(); }
          catch (error) { byId('lead-summary').textContent = error.message; }
        });
        dismiss.className = 'sylon-btn button row-dismiss';
        dismiss.setAttribute('aria-label', 'Dismiss suggestion for ' + row.name);
        dismiss.title = 'Dismiss';
        item.append(dismiss);
        if (row.manual) item.append(button('Clear priority', async () => {
          try { await api('recommendations/' + row.id, { method: 'POST', data: { action: 'restore' } }); await loadRecommendations(); }
          catch (error) { byId('lead-summary').textContent = error.message; }
        }));
        return item;
      }));
    } catch (error) { if (currentPage === 'leads') byId('recommended-leads').hidden = true; }
  }

  function loadCurrent() {
    return ({ tasks: loadTasks, deals: loadDeals, 'follow-up': loadLists, reports: loadReports, leads: loadRecommendations }[currentPage])?.();
  }

  for (const id of ['task-filter', 'task-agent']) byId(id).addEventListener('change', () => {
    filters?.save('tasks', { status: byId('task-filter').value, agent: byId('task-agent').value });
    loadTasks();
  });
  byId('task-new').addEventListener('click', () => openTask());
  byId('deal-new').addEventListener('click', () => openDeal());
  dealFilters.addEventListener('change', event => {
    if (event.target.name === 'pipeline') dealFilters.elements.stage.value = '';
    dealQuery = new URLSearchParams(new FormData(dealFilters)).toString();
    loadDeals();
  });
  byId('pipeline-edit').addEventListener('click', () => {
    const row = pipelines.find(item => item.id === dealFilters.elements.pipeline.value) ?? pipelines[0];
    if (!row) return;
    open('Edit ' + row.name + ' pipeline', [
      ['Pipeline name', 'name', { required: true, maxLength: 40 }, row.name],
      ['Stages in order', 'stages', { type: 'textarea', rows: 3, required: true, placeholder: 'Separate stages with commas' }, row.stages.join(', ')]
    ], data => submit('pipelines/' + row.id, 'PUT', { name: data.name, stages: values(data.stages) }));
  });
  byId('checklist-edit').addEventListener('click', async () => {
    const pipeline = pipelines.find(item => item.id === dealFilters.elements.pipeline.value) ?? pipelines[0];
    if (!pipeline || waiting) return;
    const initialStage = pipeline.stages.find(stage => stage === dealFilters.elements.stage.value) ?? pipeline.stages[0];
    const request = ++editorRequest;
    try {
      const { checklists, versions, emptyVersion } = await api('checklists');
      if (request !== editorRequest || currentPage !== 'deals' || dialog.open) return;
      const checklist = node('div', '', 'checklist-rows');
      const drafts = new Map();
      const add = button('Add review item', () => {
        const title = appendItem({});
        title.focus();
      });
      function appendItem(item) {
        const row = node('fieldset', '', 'checklist-item');
        const title = field('Review title', 'reviewTitle', { required: true, maxLength: 120 }, item.title);
        const days = field('Due in days', 'reviewDays', { type: 'number', min: 0, max: 365, step: 1, required: true }, item.days ?? 0);
        const reviewers = [['', 'Deal owner'], ...options(members)];
        if (item.ownerId && !reviewers.some(([id]) => id === item.ownerId)) reviewers.push([item.ownerId, 'Former agent']);
        const reviewer = field('Reviewer', 'reviewOwner', { options: reviewers }, item.ownerId);
        const remove = button('Remove item', () => {
          const adjacent = row.nextElementSibling ?? row.previousElementSibling;
          row.remove();
          refreshItems();
          (adjacent?.querySelector('input') ?? add).focus();
        });
        row.append(node('legend'), title, days, reviewer, remove);
        checklist.append(row);
        refreshItems();
        return title.querySelector('input');
      }
      function refreshItems() {
        Array.from(checklist.children).forEach((row, index) => {
          row.querySelector('legend').textContent = 'Item ' + (index + 1);
          row.querySelector('button').setAttribute('aria-label', 'Remove item ' + (index + 1));
        });
        add.disabled = checklist.children.length >= 12;
      }
      function readItems() {
        return Array.from(checklist.children).map(row => ({
          title: row.querySelector('[name=reviewTitle]').value,
          days: Number(row.querySelector('[name=reviewDays]').value),
          ownerId: row.querySelector('[name=reviewOwner]').value
        }));
      }
      let stage = initialStage;
      open('Review checklist · ' + pipeline.name, [
        ['Stage', 'stage', { options: pipeline.stages }, initialStage]
      ], data => {
        const id = pipeline.id + ':' + data.stage;
        return submit('checklists', 'POST', { pipelineId: pipeline.id, stage: data.stage, items: readItems(), version: versions[id] ?? emptyVersion });
      }, [add], [node('p', 'Deadlines count from the day you apply the checklist to a deal.', 'form-note')]);
      fields.append(checklist);
      function showStage() {
        checklist.replaceChildren();
        const id = pipeline.id + ':' + stage;
        const items = drafts.get(stage) ?? checklists[id] ?? [];
        items.forEach(appendItem);
        refreshItems();
      }
      showStage();
      form.elements.stage.addEventListener('change', () => {
        drafts.set(stage, readItems());
        stage = form.elements.stage.value;
        showStage();
      });
    } catch (error) {
      if (request === editorRequest) byId('deal-summary').textContent = error.message;
    }
  });

  async function editTemplate() {
    try {
      const { rows } = await api('templates');
      open('Reply templates', [
        ['Copy from', 'copyId', { options: [['', 'Start from scratch'], ...options(rows)] }, ''],
        ['Template name', 'name', { required: true, maxLength: 80 }, ''],
        ['Message (variables: {{contact}}, {{agent}}, {{listing}}, {{viewing}})', 'text', { type: 'textarea', rows: 5, maxLength: 1800 }, ''],
        ...(may('list.share') ? [['Visibility', 'shared', { options: [['no', 'Personal'], ['yes', 'Share with workspace']] }, 'no']] : [])
      ], data => submit('templates', 'POST', { ...data, shared: data.shared === 'yes' }));
      form.elements.copyId.addEventListener('change', () => {
        const copy = rows.find(row => row.id === form.elements.copyId.value);
        if (copy) {
          form.elements.name.value = 'Copy of ' + copy.name;
          form.elements.text.value = copy.text;
        }
      });
    } catch (error) { byId('inbox-summary').textContent = error.message; }
  }
  byId('template-open').addEventListener('click', editTemplate);
  listForm.elements.list.addEventListener('change', event => {
    listQuery = new URLSearchParams(event.target.value ? { list: event.target.value } : {}).toString();
    listIndex = -1;
    listScroll = undefined;
    loadLists();
  });
  listForm.addEventListener('submit', event => {
    event.preventDefault();
    const params = new URLSearchParams(new FormData(listForm));
    params.delete('list');
    listQuery = params.toString();
    listIndex = -1;
    listScroll = undefined;
    loadLists();
  });
  byId('list-save').addEventListener('click', () => {
    const filters = Object.fromEntries(new FormData(listForm));
    open('Save follow-up list', [
      ['List name', 'name', { required: true, maxLength: 80 }, ''],
      ...(may('list.share') ? [['Visibility', 'shared', { options: [['no', 'Personal'], ['yes', 'Share with workspace']] }, 'no']] : [])
    ], async data => {
      const saved = await submit('follow-up', 'POST', { name: data.name, shared: data.shared === 'yes', filters });
      listQuery = new URLSearchParams({ list: saved.id }).toString();
    });
  });
  byId('list-pin').addEventListener('click', async () => {
    const id = listForm.elements.list.value;
    if (!id) return;
    try {
      await api('follow-up/' + id, { method: 'POST', data: { action: pinned.includes(id) ? 'unpin' : 'pin' } });
      await loadLists();
    } catch (error) { byId('list-summary').textContent = error.message; }
  });
  byId('list-export').addEventListener('click', async () => {
    try { saveBlob(await api('follow-up.csv?' + listQuery, { download: true }), 'sylon-follow-up.csv'); }
    catch (error) { byId('list-summary').textContent = error.message; }
  });
  reportForm.addEventListener('submit', event => {
    event.preventDefault();
    reportQuery = new URLSearchParams(new FormData(reportForm)).toString();
    loadReports();
  });
  byId('report-export').addEventListener('click', async () => {
    try { saveBlob(await api('reports.csv?' + reportQuery, { download: true }), 'sylon-report.csv'); }
    catch (error) { byId('report-summary').textContent = error.message; }
  });
  byId('goal-new').addEventListener('click', () => {
    open('New goal', [
      ['Agent', 'ownerId', { options: [['', 'Entire agency'], ...options(members)] }, ''],
      ['Metric', 'metric', { options: goalMetrics }, 'worked'],
      ['From', 'from', { type: 'date', required: true }, reportForm.elements.from.value],
      ['To', 'to', { type: 'date', required: true }, reportForm.elements.to.value],
      ['Target', 'target', { type: 'number', min: 1, max: 10000, required: true }, 10]
    ], data => submit('goals', 'POST', { ...data, target: Number(data.target) }));
  });

  return {
    refresh: loadCurrent,
    loadRecommendations,
    setSession(value) {
      session = value;
      byId('report-export').hidden = !may('report.export');
      byId('list-export').hidden = !may('contact.export');
      for (const id of ['goal-new', 'pipeline-edit', 'checklist-edit']) byId(id).hidden = !may('work.settings');
    },
    async start(type, row = {}) {
      try {
        const data = await api(type === 'deals' ? 'deals' : 'tasks');
        members = data.members;
        if (type === 'deals') { pipelines = data.pipelines; openDeal(row); }
        else openTask(row);
      } catch (error) {
        byId('load-error').textContent = error.message;
        byId('load-error').hidden = false;
      }
    },
    nextContact(id) {
      if (listIndex < 0 || listSet[listIndex]?.id !== id || !listSet[listIndex + 1]) return null;
      const next = listSet[listIndex + 1];
      const control = relatedLink('Next contact · ' + next.name, 'people', next.id);
      control.addEventListener('click', () => { listIndex++; });
      return control;
    },
    navigate(page, id) {
      if (page !== currentPage || (dialog.open && id)) {
        activeRequest++;
        if (dialog.open) dialog.close();
      }
      currentPage = page;
      editorRequest++;
      loadCurrent();
      if (id && (page === 'tasks' || page === 'deals')) openExisting(page, id);
    },
    overview(workspace, shortList) {
      const due = (workspace.tasksDue ?? []).filter(row => (row.due && row.due <= workspace.overview?.today) || row.priority === 'Urgent');
      const shown = shortList(byId('overview-tasks-more'), due, 5, workspace.tasksDueTotal ?? due.length);
      byId('overview-tasks').replaceChildren(...shown.map(row => rowLink(row.title, [row.kind, row.priority, 'Due ' + dueDay(row.due)].join(' · '), 'tasks', row.id)));
      byId('overview-tasks-empty').hidden = Boolean(due.length);
    }
  };
}
