const byId = id => document.getElementById(id);
const pages = { overview: 'Overview', listings: 'Listings', conversations: 'Conversations', assistant: 'Sylon assistant' };
const rand = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 });
const shortDate = new Intl.DateTimeFormat('en-ZA', { month: 'short', day: 'numeric' });
const activityDate = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });
const listingNumber = new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 2 });
const longDate = new Intl.DateTimeFormat('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' });
const listingsFields = [
  { name: 'title', label: 'Property address or name', maxLength: 120, required: true },
  { name: 'area', label: 'Area', maxLength: 120, required: true },
  { name: 'price', label: 'Asking price (R)', type: 'number', min: 0, max: 1_000_000_000_000, step: 1, required: true },
  { name: 'status', label: 'Status', options: ['Draft', 'Active', 'Under offer', 'Sold'] },
  { name: 'description', label: 'Description (optional)', type: 'textarea', maxLength: 10000 },
  { name: 'bedrooms', label: 'Bedrooms (optional)', type: 'number', min: 0, max: 100, step: 1 },
  { name: 'bathrooms', label: 'Bathrooms (optional)', type: 'number', min: 0, max: 100, step: 0.5 },
  { name: 'sizeM2', label: 'Property size in m² (optional)', type: 'number', min: 0.01, max: 1_000_000_000, step: 0.01 },
  { name: 'property24Url', label: 'Property24 link (optional)', maxLength: 2048, inputMode: 'url',
    placeholder: 'https://www.property24.com/…', hint: 'Paste the HTTPS listing link. Leave blank to remove a saved link.' }
];
const taskFields = [
  { name: 'title', label: 'What needs your action?', maxLength: 160, required: true },
  { name: 'kind', label: 'Task type', options: [['OTP', 'Offer to Purchase'], ['Lease', 'Lease agreement'], ['Approval', 'Approval'], ['Other', 'Other']] },
  { name: 'listingId', label: 'Linked listing (optional)' },
  { name: 'contact', label: 'Contact (optional)', maxLength: 100 },
  { name: 'reason', label: 'Why does this need your attention?', type: 'textarea', maxLength: 4000, required: true },
  { name: 'dueDate', label: 'Due date (optional)', type: 'date' },
  { name: 'documentUrl', label: 'Document link (optional)', type: 'url', maxLength: 2048, hint: 'Link to the document using HTTPS. Signing and sending happen in your document service.' }
];
const conversationFields = [
  { name: 'contact', label: 'Contact name', maxLength: 100, required: true },
  { name: 'channel', label: 'Channel', options: ['WhatsApp', 'Email', 'Phone', 'In person', 'Other'] },
  { name: 'listingId', label: 'Linked listing (optional)' },
  { name: 'notes', label: 'Conversation notes', type: 'textarea', maxLength: 4000, required: true },
  { name: 'nextAction', label: 'Next step (optional)', maxLength: 180 },
  { name: 'followUp', label: 'Follow-up date (optional)', type: 'date' }
];

let workspace;
let editing;
let savePending = false;
let answerPending = false;
let pendingRecordId;
let photoChange;
let previewUrl;
const photoTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const maxPhotoBytes = 5 * 1024 * 1024;
const activity = [];
const editor = byId('editor');
const form = byId('editor-form');
const detailDialog = byId('conversation-detail');

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

async function api(path, options) {
  const response = await fetch('/api/' + path, options && {
    method: options.method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options.data)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function navigate(focus = false) {
  const requested = location.hash.slice(1);
  const page = Object.hasOwn(pages, requested) ? requested : 'overview';
  for (const view of document.querySelectorAll('[data-view]')) view.hidden = view.dataset.view !== page;
  for (const link of document.querySelectorAll('[data-page]')) {
    if (link.dataset.page === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  byId('page-name').textContent = pages[page];
  document.title = pages[page] + ' · Sylon Systems';
  if (focus && requested !== 'main') {
    byId(page + '-title').focus({ preventScroll: true });
    window.scrollTo(0, 0);
    if (page === 'assistant') {
      const log = byId('assistant-log');
      log.scrollTop = log.scrollHeight;
    }
  }
}

function formatDate(value) {
  return shortDate.format(new Date(value + 'T12:00:00'));
}

function property24Link(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || !['property24.com', 'www.property24.com'].includes(url.hostname) ||
        url.username || url.password || url.port) return null;
    return url.href;
  } catch { return null; }
}

function localDay(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

function photoDisplay(url, className, alt = '') {
  const frame = element('span', className);
  const fallback = element('span', 'photo-fallback', 'No photo');
  frame.append(fallback);
  if (url) {
    const image = element('img');
    image.alt = alt;
    image.addEventListener('load', () => { fallback.hidden = true; }, { once: true });
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = url;
    frame.append(image);
  }
  return frame;
}

function listingFacts(row) {
  return [
    row.bedrooms == null ? '' : row.bedrooms + (row.bedrooms === 1 ? ' bed' : ' beds'),
    row.bathrooms == null ? '' : listingNumber.format(row.bathrooms) + (row.bathrooms === 1 ? ' bath' : ' baths'),
    row.sizeM2 == null ? '' : listingNumber.format(row.sizeM2) + ' m²'
  ].filter(Boolean).join(' · ');
}

function conversationActions(row) {
  const actions = element('details', 'record-actions');
  const summary = element('summary', 'button icon-button', '⋯');
  summary.setAttribute('aria-label', 'Actions for ' + row.contact);
  const menu = element('div', 'record-menu');
  const edit = element('button', 'button', 'Edit');
  edit.type = 'button';
  edit.addEventListener('click', () => {
    actions.open = false;
    openEditor('conversations', row, summary);
  });
  menu.append(edit);
  actions.append(summary, menu);
  actions.addEventListener('toggle', () => {
    if (!actions.open) return;
    for (const other of document.querySelectorAll('.record-actions[open]')) {
      if (other !== actions) other.open = false;
    }
  });
  actions.addEventListener('keydown', event => {
    if (event.key === 'Escape' && actions.open) {
      actions.open = false;
      summary.focus();
    }
  });
  return actions;
}

document.addEventListener('click', event => {
  for (const actions of document.querySelectorAll('.record-actions[open]')) {
    if (!actions.contains(event.target)) actions.open = false;
  }
});

function openConversation(row) {
  const listing = workspace.listings.find(property => property.id === row.listingId);
  const values = [
    ['Channel', row.channel],
    ['Listing', listing?.title],
    ['Follow-up date', row.followUp && formatDate(row.followUp)],
    ['Next step', row.nextAction],
    ['Conversation notes', row.notes]
  ];
  const fields = values.filter(([, value]) => value).map(([label, value]) => {
    const field = element('div');
    field.append(element('dt', '', label), element('dd', '', value));
    return field;
  });
  byId('conversation-detail-title').textContent = row.contact;
  byId('conversation-detail-fields').replaceChildren(...fields);
  detailDialog.dataset.id = row.id;
  if (!detailDialog.open) {
    detailDialog.showModal();
    byId('conversation-detail-title').focus();
  }
}

function recordButton(collection, row, title, detail, status, metadata = '', note = '', urgent = false) {
  const item = element('li', collection === 'conversations' && !urgent ? 'conversation-row' : '');
  const button = element('button', 'record');
  button.type = 'button';
  button.dataset.id = row.id;
  button.dataset.collection = collection;
  const main = element('span', 'record-main');
  main.append(element('span', 'record-title', title));
  if (detail) main.append(element('span', 'record-detail', detail));
  const facts = collection === 'listings' ? listingFacts(row) : '';
  if (facts) main.append(element('span', 'listing-facts', facts));
  if (note) main.append(element('span', 'record-note', note));
  const side = element('span', 'record-side');
  if (status) {
    const className = urgent ? 'record-status urgency' + (row.followUp < localDay() ? ' overdue' : '') : 'record-status';
    side.append(element('span', className, status));
  }
  if (row.id === pendingRecordId) side.append(element('span', 'record-meta', 'Saving…'));
  if (metadata) side.append(element('span', 'record-meta', metadata));
  const content = element('span', 'record-content');
  if (collection === 'listings') content.append(photoDisplay(row.photo?.url, 'listing-thumbnail'));
  content.append(main);
  button.append(content, side);
  button.addEventListener('click', () => {
    if (collection === 'listings') openEditor(collection, row, button);
    else openConversation(row);
  });
  item.append(button);
  if (collection === 'conversations' && !urgent) item.append(conversationActions(row));
  if (collection === 'listings') {
    const href = property24Link(row.property24Url);
    if (href) {
      const link = element('a', 'property24-link', 'View on Property24');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', 'View on Property24: ' + row.title + ' (opens in a new tab)');
      item.append(link);
    }
  }
  return item;
}

const taskActions = { OTP: 'Review OTP', Lease: 'Review lease to send', Approval: 'Review approval', Other: 'Review task' };
function taskDeadline(task) {
  const today = localDay();
  if (!task.dueDate) return { label: 'No deadline', tone: 'undated' };
  if (task.dueDate < today) return { label: 'Overdue · ' + formatDate(task.dueDate), tone: 'overdue' };
  if (task.dueDate === today) return { label: 'Due today', tone: 'today' };
  return { label: 'Due ' + formatDate(task.dueDate), tone: 'upcoming' };
}
let attentionDay;
function renderAttention() {
  attentionDay = localDay();
  const tasks = workspace.tasks ?? [];
  const pending = tasks.filter(task => task.status !== 'completed').sort((a, b) =>
    (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.title.localeCompare(b.title));
  byId('attention-count').textContent = pending.length + (pending.length === 1 ? ' task needs you' : ' tasks need you');
  byId('attention-empty').hidden = pending.length > 0;
  byId('attention-tasks').replaceChildren(...pending.map(task => {
    const item = element('li', 'attention-card');
    const deadline = taskDeadline(task);
    item.dataset.urgency = deadline.tone;
    const top = element('div', 'task-top');
    top.append(element('span', 'task-kind', task.kind === 'OTP' ? 'OFFER TO PURCHASE' : task.kind.toUpperCase()), element('span', 'task-deadline', deadline.label));
    const listing = workspace.listings.find(row => row.id === task.listingId);
    const heading = element('h2', '', task.title);
    const context = element('p', 'task-context', [listing?.title, task.contact].filter(Boolean).join(' · ') || 'Personal task');
    const reason = element('p', 'task-reason', task.reason);
    const button = element('button', 'button secondary', taskActions[task.kind] ?? 'Review task');
    button.type = 'button';
    button.setAttribute('aria-label', button.textContent + ': ' + task.title);
    button.addEventListener('click', () => reviewTask(task));
    item.append(top, heading, context, reason, button);
    return item;
  }));
  const completed = tasks.filter(task => task.status === 'completed');
  byId('completed-section').hidden = completed.length === 0;
  byId('completed-summary').textContent = 'Completed tasks (' + completed.length + ')';
  byId('completed-tasks').replaceChildren(...completed.map(task => {
    const item = element('li');
    const button = element('button', 'record', task.title + ' · Completed');
    button.type = 'button'; button.addEventListener('click', () => reviewTask(task)); item.append(button); return item;
  }));
}
let reviewingTask;
let taskSavePending = false;
const taskReview = byId('task-review');
function reviewTask(task) {
  reviewingTask = task;
  byId('task-review-title').textContent = task.title;
  const listing = workspace.listings.find(row => row.id === task.listingId);
  const content = byId('task-review-content');
  content.replaceChildren(element('p', 'task-context', [listing?.title, task.contact].filter(Boolean).join(' · ') || 'Personal task'),
    element('p', 'task-deadline', taskDeadline(task).label), element('p', 'task-review-reason', task.reason));
  if (task.documentUrl) {
    const link = element('a', 'button secondary', 'Open document ↗');
    link.href = task.documentUrl; link.target = '_blank'; link.rel = 'noopener noreferrer'; content.append(link);
  }
  content.append(element('p', 'form-note', task.status === 'completed' ? 'This task is complete. Reopen it if it needs your attention again.' :
    'Review, sign or send the document in your document service. Mark this task complete once you’ve finished.'));
  byId('task-complete').textContent = task.status === 'completed' ? 'Reopen task' : 'I’ve completed this task';
  byId('task-review-error').hidden = true;
  taskReview.showModal();
}
byId('task-review-close').addEventListener('click', () => { if (!taskSavePending) taskReview.close(); });
taskReview.addEventListener('cancel', event => { if (taskSavePending) event.preventDefault(); });
byId('task-edit').addEventListener('click', () => { taskReview.close(); openEditor('tasks', reviewingTask, byId('overview-title')); });
byId('task-complete').addEventListener('click', async () => {
  if (taskSavePending || savePending) return;
  taskSavePending = true;
  for (const button of taskReview.querySelectorAll('button')) button.disabled = true;
  try {
    workspace = await api('tasks/' + reviewingTask.id, { method: 'PUT', data: { ...reviewingTask, status: reviewingTask.status === 'completed' ? 'pending' : 'completed' } });
    render(); taskReview.close(); byId('overview-title').focus();
    byId('notification').textContent = 'Task updated.';
  } catch (error) {
    byId('task-review-error').textContent = error.message; byId('task-review-error').hidden = false;
  } finally {
    taskSavePending = false;
    for (const button of taskReview.querySelectorAll('button')) button.disabled = false;
  }
});
// Keep deadline labels current when the workspace stays open overnight.
function refreshAttentionDates() {
  if (workspace && attentionDay !== localDay() && !taskReview.open && !editor.open) {
    byId('today').textContent = longDate.format(new Date());
    renderAttention();
  }
}
setInterval(refreshAttentionDates, 60000);
window.addEventListener('focus', refreshAttentionDates);

function render() {
  const { listings, conversations } = workspace;
  renderAttention();
  const followUps = conversations.filter(row => row.followUp).sort((a, b) => a.followUp.localeCompare(b.followUp));
  byId('active-count').textContent = listings.filter(row => row.status === 'Active').length;
  byId('conversation-count').textContent = conversations.length;
  byId('followup-count').textContent = followUps.length;

  const listingRows = listings.map(row => recordButton(
    'listings', row, row.title, row.area, row.status, rand.format(row.price), row.description
  ));
  const conversationRows = conversations.map(row => {
    const listing = listings.find(property => property.id === row.listingId);
    const detail = [row.channel, listing?.title].filter(Boolean).join(' · ');
    const followUp = row.followUp ? 'Follow up ' + formatDate(row.followUp) : '';
    return recordButton('conversations', row, row.contact, detail, followUp, row.nextAction, row.notes);
  });
  const today = localDay();
  const urgentRows = followUps.filter(row => row.followUp <= today).map(row => {
    const status = row.followUp < today ? 'Overdue' : 'Due today';
    return recordButton('conversations', row, row.contact, row.nextAction || 'Follow up with this contact',
      status, formatDate(row.followUp), '', true);
  });
  byId('urgent-followup-count').textContent = urgentRows.length ? urgentRows.length + ' to review' : '';
  byId('urgent-followup-empty').textContent = 'No overdue follow-ups or follow-ups due today.';
  for (const [prefix, rows] of [['listing', listingRows], ['conversation', conversationRows], ['urgent-followup', urgentRows]]) {
    byId(prefix + '-records').replaceChildren(...rows);
    byId(prefix + '-empty').hidden = rows.length > 0;
  }
}

function renderActivity() {
  const rows = activity.map(({ text, timestamp }) => {
    const row = element('li', 'activity-row');
    const time = element('time', 'record-meta', activityDate.format(timestamp));
    time.dateTime = timestamp.toISOString();
    row.append(element('span', 'record-title', text), time);
    return row;
  });
  byId('activity-records').replaceChildren(...rows);
  byId('activity-empty').hidden = rows.length > 0;
}

function editorField(field, row) {
  const label = element('label', 'field');
  label.append(element('span', '', field.label));
  const tag = field.options ? 'select' : field.type === 'textarea' ? 'textarea' : 'input';
  const control = element(tag);
  control.name = field.name;
  if (tag === 'input') control.type = field.type ?? 'text';
  for (const attribute of ['maxLength', 'required', 'min', 'max', 'step', 'inputMode', 'placeholder']) {
    if (field[attribute] !== undefined) control[attribute] = field[attribute];
  }
  for (const option of field.options ?? []) {
    const [value, text] = Array.isArray(option) ? option : [option, option];
    control.add(new Option(text, value));
  }
  if (row[field.name] != null) control.value = row[field.name];
  label.append(control);
  if (field.hint) {
    const hint = element('span', 'field-hint', field.hint);
    hint.id = field.name + '-hint';
    control.setAttribute('aria-describedby', hint.id);
    control.autocomplete = 'off';
    control.spellcheck = false;
    control.addEventListener('input', () => {
      if (control.hasAttribute('aria-invalid')) {
        control.removeAttribute('aria-invalid');
        byId('editor-error').hidden = true;
      }
    });
    label.append(hint);
  }
  return label;
}

function photoField(row) {
  const field = element('div', 'photo-field');
  const label = element('label', 'field');
  const input = element('input');
  input.type = 'file';
  input.accept = photoTypes.join(',');
  input.setAttribute('aria-describedby', 'photo-hint');
  const hint = element('p', 'field-hint', 'One JPEG, PNG, WebP or GIF up to 5 MiB.');
  hint.id = 'photo-hint';
  const error = element('p', 'field-error');
  error.id = 'photo-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const preview = element('div', 'photo-preview');
  const remove = element('button', 'button secondary', 'Remove photo');
  remove.type = 'button';
  const discard = element('button', 'button secondary', row?.photo ? 'Keep saved photo' : 'Continue without a photo');
  discard.type = 'button';
  discard.hidden = true;

  function clearError() {
    error.hidden = true;
    discard.hidden = true;
    input.removeAttribute('aria-invalid');
    input.setAttribute('aria-describedby', 'photo-hint');
  }

  function updatePreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = photoChange instanceof File ? URL.createObjectURL(photoChange) : undefined;
    const url = previewUrl ?? (photoChange === null ? undefined : row?.photo?.url);
    preview.replaceChildren(photoDisplay(url, 'photo-frame', 'Property photo preview'));
    remove.hidden = !url;
  }

  input.addEventListener('change', () => {
    const file = input.files[0];
    if (!file) return;
    clearError();
    if (!photoTypes.includes(file.type) || file.size > maxPhotoBytes || file.size === 0) {
      input.value = '';
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', 'photo-hint photo-error');
      error.textContent = 'Choose a JPEG, PNG, WebP or GIF between 1 byte and 5 MiB.';
      error.hidden = false;
      discard.hidden = false;
      return;
    }
    photoChange = file;
    updatePreview();
  });
  remove.addEventListener('click', () => {
    photoChange = row?.photo ? null : undefined;
    input.value = '';
    clearError();
    updatePreview();
    input.focus();
  });
  discard.addEventListener('click', () => {
    photoChange = undefined;
    clearError();
    updatePreview();
    input.focus();
  });
  label.append(element('span', '', 'Property photo (optional)'), input);
  field.append(label, hint, error, discard, preview, remove);
  updatePreview();
  return field;
}

function clearPhotoPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  photoChange = undefined;
}

function encodePhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      const data = reader.result;
      resolve({ contentType: file.type, dataBase64: data.slice(data.indexOf(',') + 1) });
    }, { once: true });
    reader.addEventListener('error', () => reject(new Error('Could not read the selected photo. Choose it again and retry.')), { once: true });
    reader.readAsDataURL(file);
  });
}

function openEditor(collection, row, trigger) {
  if (!workspace || savePending) return;
  clearPhotoPreview();
  editing = { collection, id: row?.id, trigger };
  const listing = collection === 'listings';
  byId('editor-title').textContent = (row ? 'Edit ' : collection === 'tasks' ? 'New ' : listing ? 'New ' : 'Log ') + (collection === 'tasks' ? 'task' : listing ? 'listing' : 'conversation');
  const listingOptions = [['', 'No linked listing'], ...workspace.listings.map(item => [item.id, item.title])];
  const fields = (listing ? listingsFields : collection === 'tasks' ? taskFields : conversationFields).map(field =>
    field.name === 'listingId' ? { ...field, options: listingOptions } : field
  );
  const controls = fields.map(field => editorField(field, row ?? {}));
  if (listing) controls.push(photoField(row));
  byId('editor-fields').replaceChildren(...controls);
  byId('editor-error').hidden = true;
  editor.showModal();
  byId('editor-fields').querySelector('input').focus();
}

function setSavePending(pending, message = '') {
  savePending = pending;
  for (const control of form.elements) control.disabled = pending;
  const status = byId('editor-pending');
  status.textContent = message;
  status.hidden = !message;
  byId('save-record').textContent = pending ? 'Saving…' : 'Save';
}

function showEditorError(message) {
  const notice = byId('editor-error');
  notice.textContent = message;
  notice.hidden = false;
}

function restoreRecordFocus(id, trigger) {
  const activeView = document.querySelector('[data-view]:not([hidden])');
  const replacement = Array.from(activeView.querySelectorAll('[data-id]')).find(button => button.dataset.id === id);
  (activeView.contains(trigger) ? trigger : replacement ?? activeView.querySelector('h1')).focus();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (savePending) return;
  const invalidPhoto = form.querySelector('input[type=file][aria-invalid=true]');
  if (invalidPhoto) {
    invalidPhoto.focus();
    return;
  }
  const { collection, id, trigger } = editing;
  const data = Object.fromEntries(new FormData(form));
  byId('editor-error').hidden = true;
  if (collection === 'listings') {
    data.price = Number(data.price);
    for (const field of ['bedrooms', 'bathrooms', 'sizeM2']) data[field] = data[field] === '' ? null : Number(data[field]);
    const value = data.property24Url.trim();
    const normalized = value ? property24Link(value) : '';
    if (normalized === null) {
      const control = form.elements.namedItem('property24Url');
      control.setAttribute('aria-invalid', 'true');
      showEditorError('Enter an HTTPS link from property24.com or www.property24.com, without a username, password or custom port. You can also leave it blank.');
      control.focus();
      return;
    }
    data.property24Url = normalized;
  }

  const previous = workspace;
  const optimistic = Boolean(id && collection !== 'tasks' && photoChange === undefined);
  const recordName = { listings: 'listing', conversations: 'conversation', tasks: 'task' }[collection];
  const feedback = byId('save-feedback');
  setSavePending(true, optimistic ? '' : photoChange instanceof File ? 'Saving listing and photo…' : 'Saving ' + recordName + '…');
  try {
    if (optimistic) {
      pendingRecordId = id;
      workspace = {
        ...previous,
        [collection]: previous[collection].map(row => row.id === id ? { ...row, ...data } : row)
      };
      editor.close();
      feedback.hidden = false;
      feedback.textContent = 'Saving ' + recordName + '…';
      render();
      restoreRecordFocus(id, trigger);
    }
    if (photoChange instanceof File) data.photo = await encodePhoto(photoChange);
    if (photoChange === null) data.photo = null;
    workspace = await api(collection + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', data });
    pendingRecordId = undefined;
    const focusWasRecord = document.activeElement.dataset.id === id || editor.open;
    render();
    if (detailDialog.open && detailDialog.dataset.id === id) {
      openConversation(workspace.conversations.find(row => row.id === id));
    }
    if (editor.open) editor.close();
    if (focusWasRecord) restoreRecordFocus(id, trigger);
    clearPhotoPreview();
    byId('notification').textContent = recordName[0].toUpperCase() + recordName.slice(1) + ' saved.';
  } catch (error) {
    if (optimistic) {
      workspace = previous;
      pendingRecordId = undefined;
      render();
      if (detailDialog.open) detailDialog.close();
      editor.showModal();
    }
    setSavePending(false);
    showEditorError(error.message);
    byId('save-record').focus();
  } finally {
    setSavePending(false);
    feedback.hidden = true;
    feedback.textContent = '';
  }
});

for (const button of document.querySelectorAll('[data-create]')) {
  button.disabled = true;
  button.addEventListener('click', () => openEditor(button.dataset.create, null, button));
}
function cancelEditor() {
  editor.close();
  clearPhotoPreview();
  restoreRecordFocus(editing.id, editing.trigger);
}
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', cancelEditor);
editor.addEventListener('cancel', event => {
  event.preventDefault();
  if (!savePending) cancelEditor();
});

function showMessage(role, text) {
  const message = element('p', 'message');
  message.dataset.role = role === 'You' ? 'you' : 'assistant';
  message.append(element('span', 'message-label', role), document.createTextNode(text));
  const log = byId('assistant-log');
  log.append(message);
  log.scrollTop = log.scrollHeight;
}

const question = byId('question');
const send = byId('assistant-form').querySelector('button');
const prompts = document.querySelectorAll('[data-prompt]');

async function ask(value) {
  if (!value || answerPending) return;
  answerPending = true;
  send.disabled = true;
  for (const button of prompts) button.disabled = true;
  showMessage('You', value);
  byId('notification').textContent = 'Sylon is checking your workspace.';
  try {
    const result = await api('assistant', { method: 'POST', data: { question: value } });
    showMessage('Sylon', result.answer);
    // The demo provider returns this heading only when it prepared a draft.
    const draft = result.mode === 'demo' && result.answer.match(/^Draft for ([^\n]+)\n\nHi /);
    if (draft) {
      activity.unshift({ text: 'Prepared a reply draft for ' + draft[1], timestamp: new Date() });
      renderActivity();
    }
  } catch (error) {
    showMessage('Sylon', 'Could not answer. ' + error.message);
  } finally {
    answerPending = false;
    send.disabled = false;
    for (const button of prompts) button.disabled = false;
    byId('notification').textContent = '';
  }
}

byId('assistant-form').addEventListener('submit', event => {
  event.preventDefault();
  const value = question.value.trim();
  if (!value || answerPending) return;
  question.value = '';
  question.focus();
  ask(value);
});
for (const button of prompts) button.addEventListener('click', () => {
  question.focus();
  ask(button.dataset.prompt);
});

function preference(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    // The workspace still works when browser storage is unavailable.
  }
}

const themeSwitch = byId('theme-switch');
function applyTheme(theme) {
  const light = theme === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  themeSwitch.setAttribute('aria-pressed', String(light));
  themeSwitch.title = light ? 'Switch to dark theme' : 'Switch to light theme';
  document.querySelector('meta[name="theme-color"]').content = light ? '#f5f7fb' : '#0b0c0e';
}
applyTheme(preference('sylon-theme'));
themeSwitch.addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(theme);
  preference('sylon-theme', theme);
});

const tour = byId('workspace-tour');
const tourStart = byId('tour-start');
const tourNext = byId('tour-next');
const tourSteps = [
  { page: 'overview', title: 'Start with what needs you', description: 'Review your most urgent tasks first. Add a task for a document or decision that needs your attention.' },
  { page: 'listings', title: 'Start with a property', description: 'Select a demo listing to see its details, or use New listing to add a property and a photo.' },
  { page: 'conversations', title: 'Keep track of enquiries', description: 'Open a conversation to read the full notes. Use its three-dot menu to edit the next step or follow-up date. Due items appear on the overview.' },
  { page: 'assistant', title: 'Ask Sylon for a hand', description: 'Try a workspace briefing or ask for a draft reply. You review the draft and decide what to send.' }
];
let tourIndex;
let tourReturnUrl;

function showTourStep() {
  const step = tourSteps[tourIndex];
  history.replaceState(history.state, '', '#' + step.page);
  navigate();
  window.scrollTo(0, 0);
  byId('tour-progress').textContent = 'Workspace tour · ' + (tourIndex + 1) + ' of ' + tourSteps.length;
  byId('tour-title').textContent = step.title;
  byId('tour-description').textContent = step.description;
  tourNext.textContent = tourIndex === tourSteps.length - 1 ? 'Finish tour' : 'Next';
  if (!tour.open) tour.showModal();
  byId('tour-title').focus();
}

function startTour() {
  if (savePending || editor.open || detailDialog.open || taskReview.open || tour.open) return;
  tourReturnUrl = location.href;
  tourIndex = 0;
  showTourStep();
}

tourStart.addEventListener('click', startTour);
byId('tour-skip').addEventListener('click', () => tour.close());
tourNext.addEventListener('click', () => {
  tourIndex += 1;
  if (tourIndex === tourSteps.length) tour.close();
  else showTourStep();
});
tour.addEventListener('close', () => {
  preference('sylon-tour-seen', 'yes');
  history.replaceState(history.state, '', tourReturnUrl);
  navigate();
  tourStart.focus();
});

byId('today').textContent = longDate.format(new Date());
window.addEventListener('hashchange', () => navigate(true));
navigate();
try {
  workspace = await api('workspace');
  render();
  for (const button of document.querySelectorAll('[data-create]')) button.disabled = false;
  tourStart.disabled = false;
  if (!preference('sylon-tour-seen')) startTour();
} catch (error) {
  const notice = byId('load-error');
  notice.textContent = 'Could not load your workspace. Refresh to try again. ' + error.message;
  notice.hidden = false;
}
