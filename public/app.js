const byId = id => document.getElementById(id);
const pages = { overview: 'Overview', listings: 'Listings', conversations: 'Conversations', assistant: 'Sylon assistant' };
const rand = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 });
const shortDate = new Intl.DateTimeFormat('en-ZA', { month: 'short', day: 'numeric' });
const longDate = new Intl.DateTimeFormat('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' });
const listingsFields = [
  { name: 'title', label: 'Property address or name', maxLength: 120, required: true },
  { name: 'area', label: 'Area', maxLength: 120, required: true },
  { name: 'price', label: 'Asking price (R)', type: 'number', min: 0, max: 1_000_000_000_000, step: 1, required: true },
  { name: 'status', label: 'Status', options: ['Draft', 'Active', 'Under offer', 'Sold'] },
  { name: 'property24Url', label: 'Property24 link (optional)', maxLength: 2048, inputMode: 'url',
    placeholder: 'https://www.property24.com/…', hint: 'Paste the HTTPS listing link. Leave blank to remove a saved link.' }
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
const editor = byId('editor');
const form = byId('editor-form');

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

function recordButton(collection, row, title, detail, status, metadata = '', note = '') {
  const item = element('li');
  const button = element('button', 'record');
  button.type = 'button';
  button.dataset.id = row.id;
  button.dataset.collection = collection;
  const main = element('span', 'record-main');
  main.append(element('span', 'record-title', title));
  if (detail) main.append(element('span', 'record-detail', detail));
  if (note) main.append(element('span', 'record-note', note));
  const side = element('span', 'record-side');
  if (status) side.append(element('span', 'record-status', status));
  if (metadata) side.append(element('span', 'record-meta', metadata));
  button.append(main, side);
  button.addEventListener('click', () => openEditor(collection, row, button));
  item.append(button);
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

function render() {
  const { listings, conversations } = workspace;
  const followUps = conversations.filter(row => row.followUp).sort((a, b) => a.followUp.localeCompare(b.followUp));
  byId('active-count').textContent = listings.filter(row => row.status === 'Active').length;
  byId('conversation-count').textContent = conversations.length;
  byId('followup-count').textContent = followUps.length;

  const listingRows = listings.map(row => recordButton('listings', row, row.title, row.area, row.status, rand.format(row.price)));
  const conversationRows = conversations.map(row => {
    const listing = listings.find(property => property.id === row.listingId);
    const detail = [row.channel, listing?.title].filter(Boolean).join(' · ');
    const followUp = row.followUp ? 'Follow up ' + formatDate(row.followUp) : '';
    return recordButton('conversations', row, row.contact, detail, followUp, row.nextAction, row.notes);
  });
  const followUpRows = followUps.slice(0, 5).map(row => recordButton(
    'conversations', row, row.contact, row.nextAction || 'Check in', formatDate(row.followUp), row.channel
  ));

  for (const [prefix, rows] of [['listing', listingRows], ['conversation', conversationRows], ['followup', followUpRows]]) {
    byId(prefix + '-records').replaceChildren(...rows);
    byId(prefix + '-empty').hidden = rows.length > 0;
  }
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

function openEditor(collection, row, trigger) {
  if (!workspace) return;
  editing = { collection, id: row?.id, trigger };
  const listing = collection === 'listings';
  byId('editor-title').textContent = (row ? 'Edit ' : listing ? 'New ' : 'Log ') + (listing ? 'listing' : 'conversation');
  const listingOptions = [['', 'No linked listing'], ...workspace.listings.map(item => [item.id, item.title])];
  const fields = listing ? listingsFields : conversationFields.map(field =>
    field.name === 'listingId' ? { ...field, options: listingOptions } : field
  );
  byId('editor-fields').replaceChildren(...fields.map(field => editorField(field, row ?? {})));
  byId('editor-error').hidden = true;
  editor.showModal();
  byId('editor-fields').querySelector('input').focus();
}

function setSavePending(pending) {
  savePending = pending;
  for (const control of form.elements) control.disabled = pending;
  byId('save-record').textContent = pending ? 'Saving…' : 'Save';
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (savePending) return;
  const { collection, id, trigger } = editing;
  const data = Object.fromEntries(new FormData(form));
  if (collection === 'listings') data.price = Number(data.price);
  byId('editor-error').hidden = true;
  if (collection === 'listings') {
    const value = data.property24Url.trim();
    const normalized = value ? property24Link(value) : '';
    if (normalized === null) {
      const control = form.elements.namedItem('property24Url');
      control.setAttribute('aria-invalid', 'true');
      const notice = byId('editor-error');
      notice.textContent = 'Enter an HTTPS link from property24.com or www.property24.com, without a username, password or custom port. You can also leave it blank.';
      notice.hidden = false;
      control.focus();
      return;
    }
    data.property24Url = normalized;
  }
  setSavePending(true);
  try {
    workspace = await api(collection + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', data });
    render();
    editor.close();
    const activeView = document.querySelector('[data-view]:not([hidden])');
    const replacement = Array.from(activeView.querySelectorAll('[data-id]')).find(button => button.dataset.id === id);
    (replacement ?? (trigger.isConnected ? trigger : activeView.querySelector('h1'))).focus();
    byId('notification').textContent = collection === 'listings' ? 'Listing saved.' : 'Conversation saved.';
  } catch (error) {
    const notice = byId('editor-error');
    notice.textContent = error.message;
    notice.hidden = false;
  } finally {
    setSavePending(false);
  }
});

for (const button of document.querySelectorAll('[data-create]')) {
  button.disabled = true;
  button.addEventListener('click', () => openEditor(button.dataset.create, null, button));
}
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => editor.close());
editor.addEventListener('cancel', event => {
  if (savePending) event.preventDefault();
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

byId('today').textContent = longDate.format(new Date());
window.addEventListener('hashchange', () => navigate(true));
navigate();
try {
  workspace = await api('workspace');
  render();
  for (const button of document.querySelectorAll('[data-create]')) button.disabled = false;
} catch (error) {
  const notice = byId('load-error');
  notice.textContent = 'Could not load your workspace. Refresh to try again. ' + error.message;
  notice.hidden = false;
}
