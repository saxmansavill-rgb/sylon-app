import { setupModalScrollLock } from './modal-lock.js';
import { setupAlertCentre } from './alerts.js';
import { setupWorkspaceTour } from './tour.js';
import { setupExamples } from './examples.js';
import { setupFeedback } from './feedback.js';
import { setupPhone } from './phone.js';
import { setupAccountScreen, restartSession } from './accounts.js';
import { activityLabel, setupPilotFeatures } from './pilot.js';
import { pager, setupCRM, showing } from './crm.js';
import { setupImport } from './import-ui.js';
import { setupLeads } from './lead-ui.js';
import { setupInbox } from './inbox.js';
import { setupWork } from './work-ui.js';
import { setupWorkflows } from './workflow-ui.js';
import { setupAppearance } from './appearance.js';
import { setupLocalAI } from './local-ai.js';
import { setupConnectionSettings } from './connection-settings.js';
import { setupBackup } from './backup-ui.js';
import { setupDesktopSettings } from './desktop-settings.js';
import { finishDesktopLaunch } from './desktop-launch.js';
import { setupAIConfig } from './ai-config.js';
import { setupChannels } from './channels.js';
import { contactChoices, contactPicker } from './contact-picker.js';
import { setupLiveUpdates } from './live-updates.js';
import { setupNotificationSettings } from './notification-settings.js';
import { setupSavedFilters } from './saved-filters.js';
import { showDatabaseUnavailable } from './database-reconnect.js';
import { clearSections, configureSections, context, element as featureElement, keepFocus, mountSections, onRegister, registeredPages, saveCheck, setupMemberSheet } from './record-sections.js';
import { maySend, shareListing } from './message-ui.js';
import { setupReminders } from './reminders.js';
import { setupLeaving } from './leaving-ui.js';
import { setupHandOver } from './hand-over-ui.js';
import './feature-list.js';
import { preparePhoto } from './photo-shrink.js';

const live = setupLiveUpdates();

const byId = id => document.getElementById(id);
setupModalScrollLock();
let lastWorkspaceHash = '#overview';
const pages = { overview: 'Overview', leads: 'Leads & contacts', routing: 'Lead routing', people: 'Leads & contacts', agency: 'Agency', listings: 'Listings', inbox: 'Inbox', tasks: 'Tasks', 'follow-up': 'Follow-up lists', deals: 'Deals', reports: 'Reports', workflows: 'Workflows', agenda: 'Calendar', reminders: 'Reminders', activity: 'Activity', assistant: 'Sylon assistant' };
const sidebar = byId('workspace-sidebar');
const navToggle = byId('nav-toggle');
const profileToggle = byId('profile-toggle');
const profileMenu = SylonUI.menu(profileToggle);
function setNavOpen(open) {
  if (!open) profileMenu.close(false);
  sidebar.toggleAttribute('data-nav-open', open);
  navToggle.setAttribute('aria-expanded', String(open));
}
navToggle.addEventListener('click', () => setNavOpen(navToggle.getAttribute('aria-expanded') !== 'true'));
sidebar.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || navToggle.getAttribute('aria-expanded') !== 'true' || navToggle.offsetWidth === 0) return;
  setNavOpen(false);
  navToggle.focus();
});
sidebar.addEventListener('click', event => {
  if (!event.target.closest('a[data-page]')) return;
  setNavOpen(false);
  const target = event.target.closest('a[data-page]');
  if (target.hash === location.hash && navToggle.offsetWidth) {
    byId(target.dataset.page + '-title')?.focus();
  }
});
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
const conversationFields = [
  { name: 'contactId', label: 'Linked person' },
  { name: 'contact', label: 'Contact name', maxLength: 100, required: true },
  { name: 'channel', label: 'Channel', options: ['WhatsApp', 'Email', 'Phone', 'In person', 'Other'] },
  { name: 'listingId', label: 'Linked listing (optional)' },
  { name: 'notes', label: 'Conversation notes', type: 'textarea', maxLength: 4000, required: true },
  { name: 'nextAction', label: 'Next step (optional)', maxLength: 180 },
  { name: 'followUp', label: 'Follow-up date (optional)', type: 'date' }
];

let workspace;
let pilotSession;
let editing;
let savePending = false;
let undoPending = false;
let threadPending = false;
let writeEpoch = 0;
let refreshPending;
let activeTransition;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let answerPending = false;
let lastAnswerSources = [];
let pendingRecordId;
let photoChange;
// Set while a chosen photo is being made smaller; a save waits for it.
let photoPreparing;
let checkingSave = false;
let previewUrl;
const photoTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const editor = byId('editor');
const form = byId('editor-form');
const detailDialog = byId('conversation-detail');
const toast = byId('save-toast');
const undoButton = byId('undo-save');
let undoChange;
let toastTimer;
let toastPulse;
let toastExit;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

let deviceAIStatus,assistantEpoch=0;
async function nativeAI(action,data){
  const result=await window.sylonLocalAI[action](data);
  if(result?.error&&typeof result.error==='object'){if(result.error.status===401)restartSession();throw Object.assign(new Error(result.error.message),{status:result.error.status});}
  return result;
}
async function api(path, options) {
  if(/^session\/(sign-out|sign-in|workspace|join-agency)/.test(path)){assistantEpoch++;await window.sylonLocalAI?.cancel().catch(()=>{});}
  if(pilotSession&&window.sylonLocalAI){
    if(path==='assistant'&&!(workspace?.brainStatus?.hosted&&workspace.brainStatus.enabled))return nativeAI('answer',options?.data);
    if(path==='assistant/usage')return nativeAI('usage');
    if(path==='assistant/connection')return nativeAI(options?.method==='POST'?'configure':'inspect',options?.data);
    if(path.startsWith('assistant/connection?address='))return nativeAI('inspect',{address:decodeURIComponent(path.split('=')[1])});
  }
  const headers = { 'Content-Type': 'application/json' };
  const workspaceId = options?.workspaceId ?? pilotSession?.account.workspaceId;
  if (workspaceId) headers['X-Sylon-Workspace'] = workspaceId;
  if (options?.key) headers['Idempotency-Key'] = options.key;
  if (options?.version) headers['If-Match'] = '"' + options.version + '"';
  const response = await fetch('/api/' + path, {
    method: options?.method,
    headers,
    body: options?.body ?? JSON.stringify(options?.data)
  });
  if (response.ok && options?.download) return response.blob();
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && pilotSession) restartSession();
    if (result.database === 'unavailable' && pilotSession) void showDatabaseUnavailable(api, pilotSession);
    throw Object.assign(new Error(result.error), { status: response.status });
  }
  return result;
}

const cacheKey = 'sylon-workspace-v3';
function readCachedWorkspace() {
  try {
    const value = JSON.parse(sessionStorage.getItem(cacheKey));
    return Array.isArray(value?.listings) && Array.isArray(value?.conversations) ? value : undefined;
  } catch {
    // Revalidation still works when browser storage is unavailable.
  }
}

function acceptWorkspace({ reminderCount, listings, conversations, conversationTotal = conversations.length, calendar = [], whatsappThreads = [], attentionTotal = whatsappThreads.length, whatsappStatus, brainStatus, overview, tasksDue = [], tasksDueTotal = tasksDue.length, listingTeam, started, examples }, forceRender = false) {
  const next = { listings, conversations, conversationTotal, calendar, whatsappThreads, attentionTotal, whatsappStatus, listingTeam, started, examples, reminderCount, brainStatus:pilotSession&&window.sylonLocalAI&&deviceAIStatus&&!(brainStatus?.hosted&&brainStatus.enabled)?deviceAIStatus:brainStatus, overview, tasksDue, tasksDueTotal };
  const serialized = JSON.stringify(next);
  const changed = forceRender || serialized !== JSON.stringify(workspace);
  workspace = next;
  if (changed) {
    const previousFocus = document.activeElement;
    const recordId = previousFocus.dataset.id;
    render();
    leadUI.workspaceChanged();
    inboxUI.workspaceChanged();
    workUI.overview(workspace, shortList);
    reminders.count(reminderCount);
    if (detailDialog.open) {
      const current = conversations.find(row => row.id === detailDialog.dataset.id);
      if (current) openConversation(current);
    }
    if (taskReview.open && !threadPending) loadReviewedThread();
    if (recordId && !previousFocus.isConnected) restoreRecordFocus(recordId, previousFocus);
  }
  document.querySelector('.workspace').removeAttribute('data-loading');
  if (!pilotSession) {
    try { sessionStorage.setItem(cacheKey, JSON.stringify({ listings, conversations })); } catch {}
  }
  for (const button of document.querySelectorAll('[data-create]')) button.disabled = false;
  byId('tour-start').disabled = false;
}

function refreshWorkspace() {
  if (refreshPending || savePending || undoPending || threadPending) return refreshPending;
  const epoch = writeEpoch;
  const notice = byId('load-error');
  refreshPending = (async () => {
    try {
      const result = await api('workspace');
      if (epoch !== writeEpoch || savePending || undoPending || threadPending) return;
      acceptWorkspace(result);
      notice.hidden = true;
    } catch (error) {
      if (epoch !== writeEpoch) return;
      document.querySelector('.workspace').removeAttribute('data-loading');
      notice.textContent = workspace
        ? 'Could not refresh. You’re viewing the last loaded workspace.'
        : 'Could not load your workspace. Refresh to try again. ' + error.message;
      notice.hidden = false;
    } finally {
      refreshPending = undefined;
    }
  })();
  return refreshPending;
}

function workspaceRoute() {
  const [page, id, loggedId] = location.hash.slice(1).split('/');
  if (page === 'conversations') return { page: 'inbox', loggedId: id };
  if (page === 'inbox' && id === 'logged' && loggedId) return { page, loggedId };
  if (page === 'calendar') return { page: 'agenda', id };
  return { page, id };
}

function navigate(focus = false, previewPage) {
  const { page: requested, id: recordId, loggedId } = workspaceRoute();
  if (requested === 'alerts' && !previewPage) {
    history.replaceState(history.state, '', lastWorkspaceHash);
    navigate(focus);
    alertsUI.open();
    return;
  }
  if (!previewPage && requested !== 'main') lastWorkspaceHash = location.hash || '#overview';
  const allowed = Object.hasOwn(pages, requested) && (requested !== 'agency' || pilotSession) &&
    (requested !== 'routing' || SylonUI.can(pilotSession, 'lead.settings'));
  const page = previewPage ?? (allowed ? requested : 'overview');
  const pageChanged = document.querySelector('[data-view]:not([hidden])')?.dataset.view !== page;
  for (const view of document.querySelectorAll('[data-view]')) view.hidden = view.dataset.view !== page;
  const navPage = page === 'people' || page === 'routing' ? 'leads' : page === 'follow-up' || page === 'workflows' ? 'tasks'
    : registeredPages().some(row => row.name === page && row.group) ? 'records' : page;
  for (const link of document.querySelectorAll('[data-page]')) {
    if (link.dataset.page === navPage) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const tab of document.querySelectorAll('.record-tabs a')) {
    if (tab.hash === '#' + page) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  document.title = pages[page] + ' · Sylon Systems';
  pilotFeatures.navigate(page);
  reminders.navigate(page);
  if (page === 'listings' && pageChanged && workspace) void loadListings();
  if (!previewPage) {
    crm.navigate(page, recordId);
    leadUI.navigate(page, recordId);
    inboxUI.navigate(page, recordId);
    workUI.navigate(page, recordId);
    workflowsUI.navigate(page, recordId);
    showFeaturePage(page, recordId);
    void alertsUI.refresh();
    openLinkedRecord(page, recordId, loggedId);
  }
  if (focus && pageChanged && requested !== 'main') {
    if (!document.querySelector('dialog[open]')) byId(page + '-title').focus({ preventScroll: true });
    window.scrollTo(0, 0);
    if (page === 'assistant') {
      const log = byId('assistant-log');
      log.scrollTop = log.scrollHeight;
    }
  }
}

async function linkedRow(collection, id) {
  const route = location.hash;
  const loaded = workspace[collection].find(record => record.id === id);
  if (loaded) return loaded;
  try {
    const { row } = await api(collection + '/' + encodeURIComponent(id));
    return location.hash === route ? row : undefined;
  } catch { return undefined; }
}

async function openLinkedRecord(page, id, loggedId) {
  if (!workspace) return;
  if (page === 'inbox' && loggedId) {
    const route = location.hash;
    const row = await linkedRow('conversations', loggedId);
    if (row) openConversation(row);
    else if (location.hash === route) inboxUI.missingLoggedConversation();
  } else if (page === 'listings' && id) {
    const row = workspace.listings.find(record => record.id === id);
    if (row && !editor.open) openEditor('listings', row, byId('listings-title'));
  } else if (page === 'agenda' && id) {
    const row = await linkedRow('calendar', id);
    if (row) pilotFeatures.showAppointment(row);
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

function photoDisplay(url, className, alt = '') {
  const frame = element('span', className);
  const fallback = element('span', 'photo-fallback', 'No photo');
  frame.append(fallback);
  if (url) {
    const image = element('img');
    image.alt = alt;
    frame.dataset.loading = '';
    image.addEventListener('load', () => {
      fallback.hidden = true;
      delete frame.dataset.loading;
    }, { once: true });
    image.addEventListener('error', () => {
      delete frame.dataset.loading;
      image.remove();
    }, { once: true });
    image.loading = 'lazy';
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
  const contact = byId('conversation-contact');
  contact.hidden = !row.contactId;
  contact.href = '#people/' + (row.contactId ?? '');
  byId('conversation-edit').onclick = () => {
    detailDialog.close();
    const link = byId('inbox-list').querySelector('[data-id="' + CSS.escape(row.id) + '"]');
    openEditor('conversations', row, link ?? byId('inbox-title'));
  };
  byId('conversation-schedule').onclick = () => {
    detailDialog.close();
    pilotFeatures.openAppointment({ conversationId: row.id, listingId: row.listingId, kind: 'Follow-up', title: ('Follow-up · ' + row.contact).slice(0, 120) });
  };
  detailDialog.dataset.id = row.id;
  if (!detailDialog.open) {
    detailDialog.showModal();
    byId('conversation-detail-title').focus();
  }
}

byId('conversation-contact').addEventListener('click', () => detailDialog.close());
const grip = byId('conversation-grip');
let sheetDrag;
let sheetExit;
grip.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || sheetExit) return;
  const offset = detailDialog.getBoundingClientRect().bottom - window.innerHeight;
  sheetDrag = { pointer: event.pointerId, start: event.clientY, offset, distance: offset };
  grip.setPointerCapture(event.pointerId);
  detailDialog.style.setProperty('--sheet-drag', offset + 'px');
  detailDialog.dataset.dragging = '';
});
grip.addEventListener('pointermove', event => {
  if (sheetDrag?.pointer !== event.pointerId) return;
  const raw = sheetDrag.offset + event.clientY - sheetDrag.start;
  const boundary = detailDialog.offsetHeight;
  sheetDrag.distance = raw < 0 ? raw * 0.22 : raw > boundary ? boundary + (raw - boundary) * 0.22 : raw;
  detailDialog.style.setProperty('--sheet-drag', sheetDrag.distance + 'px');
});
function finishSheetDrag(event) {
  if (sheetDrag?.pointer !== event.pointerId) return;
  const dismiss = event.type === 'pointerup' && sheetDrag.distance > Math.min(84, detailDialog.offsetHeight * 0.3);
  sheetDrag = undefined;
  delete detailDialog.dataset.dragging;
  if (!dismiss) {
    detailDialog.style.removeProperty('--sheet-drag');
    return;
  }
  if (reducedMotion.matches) detailDialog.close();
  else {
    detailDialog.dataset.dismissing = '';
    detailDialog.style.setProperty('--sheet-drag', detailDialog.offsetHeight + 'px');
    sheetExit = setTimeout(() => detailDialog.close(), 160);
  }
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) grip.addEventListener(type, finishSheetDrag);
detailDialog.addEventListener('close', () => {
  clearTimeout(sheetExit);
  sheetExit = undefined;
  sheetDrag = undefined;
  delete detailDialog.dataset.dragging;
  delete detailDialog.dataset.dismissing;
  detailDialog.style.removeProperty('--sheet-drag');
  if (workspaceRoute().loggedId === detailDialog.dataset.id) history.replaceState(null, '', '#inbox');
});

function recordButton(collection, row, title, detail, status, metadata = '', note = '', priority = '') {
  const item = element('li');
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
    const className = priority ? 'record-status urgency' + (priority === 'overdue' ? ' overdue' : '') : 'record-status';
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

function threadContext(thread) {
  const listing = workspace.listings.find(row => row.id === thread.listingId);
  return [thread.contact, listing?.title].filter(Boolean).join(' · ');
}

function renderAttention() {
  const threads = workspace.whatsappThreads ?? [];
  const total = workspace.attentionTotal ?? threads.length;
  const status = workspace.whatsappStatus;
  // Nothing to show until WhatsApp is connected: Preferences, the Inbox and the getting started list offer that.
  byId('attention-count').closest('section').hidden = !status?.connected;
  const replyStatusNote = byId('whatsapp-reply-status');
  replyStatusNote.hidden = !status?.connected;
  replyStatusNote.textContent = status?.autoReply ? 'Automatic replies are on for routine property enquiries.' : 'Automatic replies are off.';
  const pending = threads.filter(thread => !thread.handoff?.manual && ['waiting', 'owned'].includes(thread.handoff?.status)).sort((a, b) =>
    Number(b.handoff.urgent) - Number(a.handoff.urgent) || a.handoff.openedAt.localeCompare(b.handoff.openedAt));
  byId('attention-count').textContent = !status ? 'Checking WhatsApp handoffs…' : total === 1 ? '1 chat needs you' : total + ' chats need you' +
    (total > pending.length ? ' · showing the ' + pending.length + ' most urgent' : '');
  byId('attention-empty').hidden = !status || pending.length > 0;
  byId('attention-tasks').replaceChildren(...pending.map(thread => {
    const { handoff } = thread;
    const card = element('li', 'attention-card');
    card.dataset.urgency = handoff.urgent ? 'urgent' : 'review';
    const top = element('div', 'task-top');
    const label = handoff.status === 'owned' ? 'You’re handling this' : handoff.urgent ? 'Priority handoff' : 'Needs review';
    top.append(element('span', 'task-kind', 'WhatsApp'), element('span', 'task-deadline', label));
    const message = thread.messages.find(row => row.id === handoff.messageId);
    const preview = message?.text ? element('p', 'handoff-preview', message.text) : null;
    const button = element('button', 'sylon-btn button secondary', 'Review chat');
    button.type = 'button';
    button.setAttribute('aria-label', 'Review chat with ' + thread.contact + ': ' + handoff.title);
    button.addEventListener('click', () => reviewThread(thread.id));
    card.append(top, element('h2', '', handoff.title), element('p', 'task-context', threadContext(thread)),
      element('p', 'task-reason', handoff.reason));
    if (preview) card.append(preview);
    card.append(button);
    return card;
  }));
}

let reviewingThreadId;
let reviewedThread;
let threadRequest = 0;
let replyAttempt;
const taskReview = byId('task-review');
const replyForm = byId('whatsapp-reply-form');
const replyInput = byId('whatsapp-reply');
const taskAction = byId('task-action');

function renderThread(thread) {
  byId('task-review-title').textContent = thread.contact;
  const content = byId('task-review-content');
  const log = element('ol', 'whatsapp-messages');
  for (const message of thread.messages) {
    const item = element('li', 'whatsapp-message');
    const author = { incoming: thread.contact, sylon: 'Sylon', agent: 'You' }[message.direction];
    const label = element('strong', '', author);
    if (message.at) {
      const time = element('time', '', activityDate.format(new Date(message.at)));
      time.dateTime = message.at;
      label.append(' · ', time);
    }
    item.append(label, element('p', '', message.text));
    const delivery = { cancelled: 'Send cancelled.', attempted: 'Waiting for provider confirmation.',
      accepted: 'Accepted by WhatsApp.', delivered: 'Delivered.', failed: 'Delivery failed.',
      uncertain: 'Send unconfirmed. Check WhatsApp before trying again.' }[message.delivery];
    if (delivery) item.append(element('span', 'form-note', delivery));
    log.append(item);
  }
  const handoff = thread.handoff;
  const ownership = { waiting: 'Sylon has paused replies and is waiting for you.', owned: 'You’re handling this chat. Sylon’s replies are paused.', resolved: 'This handoff is handled. Sylon’s replies are still paused.' };
  content.replaceChildren(element('p', 'task-context', threadContext(thread)));
  if (handoff?.reason) content.append(element('p', 'task-review-reason', handoff.reason));
  if (handoff) content.append(element('p', 'form-note', ownership[handoff.status]));
  const excluded = Boolean(thread.excluded);
  const controls = element('div', 'pilot-actions chat-controls');
  const addControl = (text, action) => {
    const control = element('button', 'sylon-btn button secondary', text);
    control.type = 'button';
    control.addEventListener('click', () => changeThread({ action }));
    controls.append(control);
  };
  if (excluded) {
    content.replaceChildren(element('p', 'form-note', 'Sylon ignores new messages in this chat. Including it starts a new work transcript.'));
    addControl('Include future work messages', 'include-chat');
  } else {
    addControl(thread.paused ? 'Unpause Sylon' : 'Pause Sylon', thread.paused ? 'unpause' : 'pause');
    const exclusion = element('details');
    const summary = element('summary', '', 'Exclude chat');
    const warning = element('p', 'form-note', 'Removes this chat’s saved messages, drafts, activity and captured enquiries from Sylon and ignores future messages. A contact with files or deals stays.');
    const confirm = element('button', 'sylon-btn button secondary', 'Confirm exclusion');
    confirm.type = 'button';
    confirm.addEventListener('click', () => changeThread({ action: 'exclude-chat' }));
    exclusion.append(summary, warning, confirm);
    content.append(exclusion);
  }
  content.append(controls);
  if (!excluded) {
    const inboxLink = element('a', 'sylon-btn button secondary', 'Open in Inbox');
    inboxLink.href = '#inbox/' + thread.id;
    inboxLink.addEventListener('click', () => taskReview.close());
    controls.append(inboxLink);
  }
  if (!excluded && (workspace.brainStatus?.demo === false || workspace.brainStatus?.connected)) {
    const approved = thread.brainAccess === 'approved';
    const scope = element('div', 'brain-access');
    const toggle = element('button', 'sylon-btn button secondary', approved ? 'Remove AI access' : 'Allow AI access');
    toggle.type = 'button';
    toggle.addEventListener('click', () => changeThread({ action: approved ? 'exclude-ai' : 'approve-ai' }));
    const note = approved
      ? workspace.whatsappStatus?.autoReply ? 'Sylon can use this work chat to answer questions and send routine replies.' : 'Sylon can use relevant excerpts from this work chat for answers and drafts.'
      : workspace.whatsappStatus?.autoReply
        ? 'A message with a verified listing link can get an AI reply. Approve only work chats to let Sylon use earlier messages.'
        : 'Approve only work chats. Relevant excerpts may be shared with the configured AI provider.';
    scope.append(toggle, element('p', 'form-note', note));
    if (approved && SylonUI.can(pilotSession, 'lead.route') && thread.messages.some(row => row.direction === 'incoming')) {
      const capture = element('button', 'sylon-btn button secondary', 'Capture latest as enquiry');
      capture.type = 'button';
      capture.addEventListener('click', async () => {
        if (threadPending) return;
        capture.disabled = true;
        threadPending = true;
        const warning = byId('task-review-error');
        warning.hidden = true;
        try {
          const result = await api('leads/whatsapp', { method: 'POST', data: { threadIds: [thread.id] } });
          taskReview.close();
          await refreshWorkspace();
          location.hash = '#leads/' + result.leads[0].id;
        } catch (error) {
          warning.textContent = error.message;
          warning.hidden = false;
        } finally {
          threadPending = false;
          capture.disabled = false;
          refreshWorkspace();
        }
      });
      scope.append(capture);
    }
    content.append(scope);
  }
  if (thread.draft) {
    const draft = element('div', 'whatsapp-message');
    draft.append(element('strong', '', 'Draft prepared by Sylon'), element('p', '', thread.draft.text));
    if (handoff?.status === 'owned' && workspace.whatsappStatus?.canSend) {
      const use = element('button', 'sylon-btn button secondary', 'Use draft');
      use.type = 'button';
      use.addEventListener('click', () => {
        replyInput.value = thread.draft.text;
        replyInput.focus();
      });
      draft.append(use);
    }
    content.append(draft);
  }
  if (thread.earlierMessages) {
    content.append(element('p', 'form-note', thread.earlierMessages + (thread.earlierMessages === 1 ? ' earlier message' : ' earlier messages') + ' · Open in Inbox to read the whole chat.'));
  }
  content.append(log);
  log.scrollTop = log.scrollHeight;
  byId('whatsapp-open').hidden = excluded;
  byId('whatsapp-open').href = 'https://wa.me/' + thread.sender;
  const actions = { waiting: ['take-over', 'Take over chat'], owned: ['resolve', 'Mark handled'], resolved: ['resume', 'Return to Sylon'] };
  const next = excluded ? undefined : actions[handoff?.status ?? 'waiting'];
  taskAction.hidden = !next;
  if (next) [taskAction.dataset.action, taskAction.textContent] = next;
  replyForm.hidden = excluded || handoff?.status !== 'owned' || !workspace.whatsappStatus?.canSend;
}

function showReviewedThread(thread) {
  if (JSON.stringify(thread) === JSON.stringify(reviewedThread)) return;
  reviewedThread = thread;
  renderThread(thread);
  const log = byId('task-review-content').querySelector('.whatsapp-messages');
  if (log) log.scrollTop = log.scrollHeight;
}

async function loadReviewedThread() {
  const id = reviewingThreadId;
  const request = ++threadRequest;
  try {
    const { thread } = await api('whatsapp/threads/' + encodeURIComponent(id));
    if (request === threadRequest && taskReview.open && reviewingThreadId === id && !threadPending) showReviewedThread(thread);
  } catch (error) {
    if (request !== threadRequest || !taskReview.open || reviewingThreadId !== id || reviewedThread) return;
    byId('task-review-content').replaceChildren(element('p', 'form-note', error.message));
  }
}

function reviewThread(id) {
  if (savePending || undoPending || threadPending) return;
  const listed = workspace.whatsappThreads.find(row => row.id === id);
  reviewingThreadId = id;
  reviewedThread = undefined;
  replyInput.value = '';
  replyAttempt = undefined;
  byId('task-review-error').hidden = true;
  if (listed) renderThread(listed);
  else {
    byId('task-review-title').textContent = 'WhatsApp chat';
    byId('task-review-content').replaceChildren(element('p', 'form-note', 'Loading chat…'));
    taskAction.hidden = replyForm.hidden = byId('whatsapp-open').hidden = true;
  }
  taskReview.showModal();
  const log = byId('task-review-content').querySelector('.whatsapp-messages');
  if (log) log.scrollTop = log.scrollHeight;
  loadReviewedThread();
}

async function changeThread(data, trigger) {
  if (threadPending || savePending || undoPending) return false;
  const done = trigger && SylonUI.beginButton(trigger);
  threadPending = true;
  writeEpoch += 1;
  const controls = [...taskReview.querySelectorAll('button, textarea')].filter(control => !control.disabled && control !== trigger);
  for (const control of controls) control.disabled = true;
  byId('task-review-error').hidden = true;
  try {
    const result = await api('whatsapp/threads/' + reviewingThreadId, { method: 'POST', data });
    acceptWorkspace(result);
    if (result.thread) showReviewedThread(result.thread);
    else taskReview.close();
    if (data.action === 'exclude-chat') {
      replyInput.value = '';
      replyAttempt = undefined;
    }
    byId('notification').textContent = 'WhatsApp conversation updated.';
    done?.(data.action === 'reply' ? 'Reply submitted.' : 'Conversation updated.');
    return true;
  } catch (error) {
    byId('task-review-error').textContent = error.message;
    byId('task-review-error').hidden = false;
    return false;
  } finally {
    done?.();
    threadPending = false;
    for (const control of controls) control.disabled = false;
  }
}

byId('task-review-close').addEventListener('click', () => { if (!threadPending) taskReview.close(); });
taskReview.addEventListener('cancel', event => { if (threadPending) event.preventDefault(); });
taskAction.addEventListener('click', async () => {
  const action = taskAction.dataset.action;
  if (await changeThread({ action }, taskAction)) {
    if (action === 'resolve' || action === 'resume') {
      taskReview.close();
      document.querySelector('[data-view]:not([hidden]) h1').focus();
    } else (replyForm.hidden ? taskAction : replyInput).focus();
  }
});
replyForm.addEventListener('submit', async event => {
  event.preventDefault();
  const text = replyInput.value.trim();
  if (!text) return;
  if (replyAttempt?.text !== text) replyAttempt = { action: 'reply', text, requestId: crypto.randomUUID() };
  if (await changeThread(replyAttempt, event.submitter ?? replyForm.querySelector('[type=submit]'))) {
    replyInput.value = '';
    replyAttempt = undefined;
  }
  replyInput.focus();
});

const whatsappPage = () => {
  const { page } = workspaceRoute();
  return !document.hidden && workspace?.whatsappStatus?.configured && (!page || page === 'overview' || page === 'inbox');
};
setInterval(() => { if (whatsappPage() && live.pollDue('workspace')) refreshWorkspace(); }, 5000);
live.onChange(topics => { if (topics.has('inbox') && whatsappPage()) refreshWorkspace(); });

function render() {
  const { listings, conversations } = workspace;
  renderSetupChecklist();
  renderAttention();
  const followUps = workspace.overview?.followUps ?? [];
  byId('active-count').textContent = listings.filter(row => row.status === 'Active').length;
  byId('conversation-count').textContent = workspace.conversationTotal ?? conversations.length;
  byId('followup-count').textContent = workspace.overview?.followUpTotal ?? followUps.length;

  if (workspaceRoute().page === 'listings') void loadListings();
  const conversationsById = new Map(conversations.map(row => [row.id, row]));
  const urgentRows = followUps.filter(row => row.priority !== 'later').flatMap(row => {
    const conversation = conversationsById.get(row.conversationId);
    if (!conversation) return [];
    const label = row.priority === 'overdue' ? 'Overdue' : 'Due today';
    return [recordButton('conversations', conversation, row.contact, row.nextAction,
      label, formatDate(row.dueDate), '', row.priority)];
  });
  const due = workspace.overview?.dueTotal ?? urgentRows.length;
  const followUpsShown = shortList(byId('urgent-followup-more'), urgentRows, 6, due);
  byId('urgent-followup-count').textContent = due ? due + ' to review' + (due > followUpsShown.length ? ' · showing ' + followUpsShown.length : '') : '';
  byId('urgent-followup-empty').textContent = workspace.overview ? 'No overdue follow-ups or follow-ups due today.' : 'Checking follow-ups…';
  byId('urgent-followup-records').replaceChildren(...followUpsShown);
  byId('urgent-followup-empty').hidden = urgentRows.length > 0;
  renderActivity();
  renderBrainStatus();
  renderAssistantWork();
  pilotFeatures.render(workspace);
}

// The Listings page asks the server for one page of listings at a time, searched by title, area, status and
// description.
const listingFilters = byId('listing-filters');
const listingPages = pager(byId('listing-records'), 100, () => loadListings());
const listingSelect = byId('listing-select');
const listingBulk = byId('listing-bulk');
let listingRequest = 0;
let listingTimer;
// In an agency each listing names its listing agent and any co-agents (F5).
const listingAgentLine = row => row.agentName ? 'Agent: ' + row.agentName + (row.coAgentNames?.length ? ' with ' + row.coAgentNames.join(', ') : '') : '';
function listingChoices(select, options, empty) {
  const chosen = select.value;
  select.replaceChildren(...(empty ? [new Option(empty, '')] : []), ...options.map(row => new Option(row.name, row.id)));
  select.value = options.some(row => row.id === chosen) ? chosen : '';
}
async function loadListings() {
  clearTimeout(listingTimer);
  const request = ++listingRequest;
  const q = listingFilters.elements.q.value.trim();
  const status = listingFilters.elements.status.value;
  const agent = listingFilters.elements.agent.value;
  try {
    const result = await api('listings?' + new URLSearchParams({ q, status, agent, limit: listingPages.limit(q + '\n' + status + '\n' + agent) }));
    if (request !== listingRequest) return;
    byId('listing-agent-filter').hidden = !result.agency;
    listingChoices(listingFilters.elements.agent, result.agents ?? [], 'All agents');
    listingSelect.hidden = !result.canAssign;
    if (!result.canAssign) listingSelect.setAttribute('aria-pressed', 'false');
    listingChoices(listingBulk.elements.ownerId, workspace?.listingTeam?.members ?? []);
    listingBulk.hidden = true;
    const selecting = result.canAssign && listingSelect.getAttribute('aria-pressed') === 'true';
    byId('listing-records').replaceChildren(...result.rows.map(row => {
      const item = recordButton('listings', row, row.title, [row.area, result.agency ? listingAgentLine(row) : ''].filter(Boolean).join(' · '),
        row.status, rand.format(row.price), row.description);
      if (!selecting) return item;
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.value = row.id;
      checkbox.setAttribute('aria-label', 'Select ' + row.title);
      checkbox.addEventListener('change', () => { listingBulk.hidden = !byId('listing-records').querySelector('input:checked'); });
      const body = element('div');
      body.append(...item.childNodes);
      item.className = 'crm-selectable';
      item.replaceChildren(checkbox, body);
      return item;
    }));
    const empty = byId('listing-empty');
    empty.hidden = result.rows.length > 0;
    empty.textContent = q || status || agent ? 'No listings match this search.' : 'Add a listing to get started.';
    byId('listing-first').hidden = empty.hidden || Boolean(q || status || agent);
    // The empty page offers importing beside Add listing, so the row above is for when there are listings.
    byId('listing-tools').hidden = !byId('listing-first').hidden;
    byId('listing-summary').textContent = result.total ? result.total + (result.total === 1 ? ' listing' : ' listings') +
      showing(result.total, result.rows.length) : '';
    listingPages.update(result.rows.length, result.total);
  } catch (error) {
    if (request === listingRequest) byId('listing-summary').textContent = 'Could not load listings. ' + error.message;
  }
}
listingFilters.addEventListener('submit', event => {
  event.preventDefault();
  void loadListings();
});
listingFilters.elements.q.addEventListener('input', () => {
  clearTimeout(listingTimer);
  listingTimer = setTimeout(loadListings, 250);
});
listingFilters.elements.status.addEventListener('change', () => void loadListings());
listingFilters.elements.agent.addEventListener('change', () => void loadListings());
listingSelect.addEventListener('click', () => {
  listingSelect.setAttribute('aria-pressed', String(listingSelect.getAttribute('aria-pressed') !== 'true'));
  void loadListings();
});
listingBulk.addEventListener('submit', async event => {
  event.preventDefault();
  const ids = [...byId('listing-records').querySelectorAll('input:checked')].map(control => control.value);
  const agent = listingBulk.elements.ownerId.selectedOptions[0]?.text;
  if (!ids.length || !confirm('Make ' + agent + ' the listing agent for ' + ids.length + (ids.length === 1 ? ' listing?' : ' listings?'))) return;
  const done = SylonUI.beginButton(event.submitter ?? listingBulk.querySelector('[type=submit]'));
  if (!done) return;
  try {
    const result = await api('listings/assign', { method: 'POST', data: { ids, ownerId: listingBulk.elements.ownerId.value } });
    acceptWorkspace(result, true);
    await loadListings();
    byId('listing-summary').textContent += ' · ' + result.changed + (result.changed === 1 ? ' listing' : ' listings') + ' reassigned.';
    done('Listings reassigned.');
  } catch (error) {
    byId('listing-summary').textContent = 'Could not reassign these listings. ' + error.message;
  } finally { done(); }
});

function renderActivity() {
  // The latest few; "View history" has the rest.
  const rows = (workspace.overview?.activity ?? []).slice(0, 6).map(event => {
    const row = element('li', 'activity-row');
    const time = element('time', 'record-meta', activityDate.format(new Date(event.createdAt)));
    time.dateTime = event.createdAt;
    const label = activityLabel(event) + (event.contact ? ' · ' + event.contact : '');
    const title = element('span', 'record-title', label);
    if (event.demo) title.append(element('span', 'record-meta', ' · Demo record'));
    row.append(title, time);
    return row;
  });
  byId('activity-records').replaceChildren(...rows);
  byId('activity-empty').textContent = workspace.overview ? 'No Sylon replies or drafts yet.' : 'Loading Sylon activity…';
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
  const hint = element('p', 'field-hint', 'One JPEG, PNG or WebP. Large photos are made smaller and their location details removed. A GIF stays as it is, up to 5 MB.');
  hint.id = 'photo-hint';
  const preparing = element('p', 'field-hint');
  preparing.setAttribute('role', 'status');
  const error = element('p', 'field-error');
  error.id = 'photo-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const preview = element('div', 'photo-preview');
  const remove = element('button', 'sylon-btn button secondary', 'Remove photo');
  remove.type = 'button';
  const discard = element('button', 'sylon-btn button secondary', row?.photo ? 'Keep saved photo' : 'Continue without a photo');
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
    preview.replaceChildren(...(url ? [photoDisplay(url, 'photo-frame', 'Property photo preview')] : []));
    preview.hidden = !url;
    remove.hidden = !url;
  }

  // Only the newest choice counts, and Remove or Keep saved photo cancel one still being prepared.
  function cancelPreparing() {
    photoPreparing = undefined;
    preparing.textContent = '';
  }
  input.addEventListener('change', () => {
    const file = input.files[0];
    if (!file) return;
    clearError();
    preparing.textContent = 'Preparing photo…';
    const current = preparePhoto(file).then(ready => {
      if (photoPreparing !== current) return;
      cancelPreparing();
      photoChange = ready;
      updatePreview();
    }, problem => {
      if (photoPreparing !== current) return;
      cancelPreparing();
      input.value = '';
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', 'photo-hint photo-error');
      error.textContent = problem.message;
      error.hidden = false;
      discard.hidden = false;
    });
    photoPreparing = current;
  });
  remove.addEventListener('click', () => {
    cancelPreparing();
    photoChange = row?.photo ? null : undefined;
    input.value = '';
    clearError();
    updatePreview();
    input.focus();
  });
  discard.addEventListener('click', () => {
    cancelPreparing();
    photoChange = undefined;
    clearError();
    updatePreview();
    input.focus();
  });
  label.append(element('span', '', 'Property photo (optional)'), input);
  field.append(label, hint, preparing, error, discard, preview, remove);
  updatePreview();
  // Someone who may only look sees the photo, not the controls to change it.
  if (row?.canEdit === false) {
    label.hidden = hint.hidden = remove.hidden = true;
    field.hidden = !row.photo?.url;
  }
  return field;
}

function clearPhotoPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  photoChange = undefined;
  photoPreparing = undefined;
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
  if (!workspace || savePending || undoPending || threadPending) return;
  clearPhotoPreview();
  editing = { collection, id: row?.id, original: row, trigger };
  const listing = collection === 'listings';
  // Everyone can open a listing; only its agents and managers change it. Read-only members change nothing (F6).
  const readOnly = listing ? row?.canEdit === false : !SylonUI.can(currentSession, 'conversation.edit');
  byId('editor-title').textContent = readOnly ? (listing ? 'Listing' : 'Conversation') : (row ? 'Edit ' : listing ? 'New ' : 'Log ') + (listing ? 'listing' : 'conversation');
  const listingOptions = [['', 'No linked listing'], ...workspace.listings.map(item => [item.id, item.title])];
  const fields = (listing ? listingsFields : conversationFields).map(field =>
    field.name === 'listingId' ? { ...field, options: listingOptions } :
      field.name === 'contactId' ? { ...field, options: contactChoices([['', 'Create a contact']], row?.contactId, { [row?.contactId]: row?.contact }) } : field
  );
  const controls = fields.map(field => editorField(field, row ?? {}));
  if (listing) controls.push(photoField(row));
  const essential = listing ? ['title', 'area', 'price', 'status'] : ['contactId', 'contact', 'channel', 'notes'];
  const more = element('details', 'workspace-disclosure editor-options');
  const optional = element('div', 'fields');
  more.append(element('summary', '', listing ? 'More listing details' : 'Listing and follow-up'), optional);
  fields.forEach((field, index) => {
    if (!essential.includes(field.name)) optional.append(controls[index]);
  });
  const agentControls = listing ? listingAgentFields(row) : [];
  const listingActions = [];
  if (listing && row) {
    const actions = element('div', 'crm-actions');
    const schedule = element('button', 'sylon-btn button secondary', 'Schedule viewing');
    schedule.type = 'button';
    schedule.addEventListener('click', () => {
      cancelEditor();
      pilotFeatures.openAppointment({ listingId: row.id, title: ('Viewing · ' + row.title).slice(0, 120) });
    });
    const deal = element('button', 'sylon-btn button secondary', 'New deal');
    deal.type = 'button';
    deal.addEventListener('click', () => {
      cancelEditor();
      workUI.start('deals', { listingId: row.id, title: row.title });
    });
    schedule.hidden = !SylonUI.can(currentSession, 'appointment.edit');
    deal.hidden = !SylonUI.can(currentSession, 'deal.edit');
    const share = element('button', 'sylon-btn button secondary', 'Share');
    share.type = 'button';
    share.addEventListener('click', () => shareListing({ listingId: row.id }));
    share.hidden = !maySend();
    actions.append(schedule, deal, share);
    if (!schedule.hidden || !deal.hidden || !share.hidden) listingActions.push(actions);
  }
  more.addEventListener('invalid', () => { more.open = true; }, true);
  byId('editor-fields').replaceChildren(...listingActions, ...controls.filter((_, index) => essential.includes(fields[index]?.name)),
    ...(listing ? [controls.at(-1)] : []), ...agentControls, more);
  byId('editor-readonly').textContent = listing ? 'Only this listing\'s agents and managers can edit it.' : 'Your role can view conversations but not change them.';
  byId('editor-readonly').hidden = !readOnly;
  byId('save-record').hidden = readOnly;
  if (readOnly) for (const control of byId('editor-fields').querySelectorAll('input, select, textarea')) lockControl(control);
  if (!listing) {
    const person = form.elements.namedItem('contactId');
    const name = form.elements.namedItem('contact');
    const syncName = () => {
      name.readOnly = Boolean(person.value);
      if (person.value) name.value = person.selectedOptions[0].text;
    };
    person.addEventListener('change', syncName);
    if (person.value) name.readOnly = true;
    contactPicker(person, api);
  }
  byId('editor-error').hidden = true;
  if (listing && row) mountSections(byId('editor-sections'), 'listing', row);
  else clearSections(byId('editor-sections'));
  editor.showModal();
  (byId('editor-fields').querySelector('input:not(:disabled)') ?? form.querySelector('[data-close]')).focus();
}

function lockControl(control) {
  control.disabled = true;
  control.dataset.locked = 'true';
}

// Listing agent and co-agents, in an agency. Managers choose the listing agent; managers and the listing agent
// choose co-agents. A new listing is the creator's.
function listingAgentFields(row) {
  const team = workspace.listingTeam;
  if (!team?.agency) return [];
  const me = pilotSession?.account.id ?? '';
  const owner = row?.ownerId ?? me;
  const members = team.members.map(member => [member.id, member.name]);
  const owners = members.some(([id]) => id === owner) ? members : [[owner, row?.agentName ?? 'Former member'], ...members];
  const agent = editorField({ name: 'ownerId', label: 'Listing agent', options: owners }, { ownerId: owner });
  const coAgents = editorField({ name: 'coAgentIds', label: 'Co-agents (optional)', options: members.filter(([id]) => id !== owner),
    hint: 'Co-agents can edit this listing too. Hold Ctrl or Cmd to choose more than one.' }, {});
  const select = coAgents.querySelector('select');
  select.multiple = true;
  for (const option of select.options) option.selected = Boolean(row?.coAgentIds?.includes(option.value));
  if (!team.canAssign) lockControl(agent.querySelector('select'));
  if (!team.canAssign && owner !== me) lockControl(select);
  return [agent, coAgents];
}

function setSavePending(pending, message = '') {
  savePending = pending;
  for (const control of form.elements) {
    if (control.id !== 'save-record') control.disabled = pending || control.dataset.locked === 'true';
  }
  const status = byId('editor-pending');
  status.textContent = message;
  status.hidden = !message;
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

function dismissToast() {
  clearTimeout(toastTimer);
  undoChange = undefined;
  if (toast.hidden || reducedMotion.matches) {
    toast.hidden = true;
    return;
  }
  toastExit?.cancel();
  const exit = toast.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(4px)' }], {
    duration: 144, easing: 'ease-in', fill: 'forwards'
  });
  toastExit = exit;
  exit.finished.then(() => {
    if (toastExit !== exit) return;
    toast.hidden = true;
    exit.cancel();
    toastExit = undefined;
  }, () => {});
}

function showSaveToast(message, change, success = true) {
  clearTimeout(toastTimer);
  toastExit?.cancel();
  toastExit = undefined;
  undoChange = change;
  toast.hidden = false;
  byId('toast-message').textContent = message;
  byId('notification').textContent = change ? message + ' Undo is available.' : message;
  undoButton.hidden = !change;
  if (!change) toastTimer = setTimeout(dismissToast, 5000);
  toastPulse?.cancel();
  if (success && !reducedMotion.matches) toastPulse = toast.animate([
    { boxShadow: '0 0 0 0 var(--selection-line)' },
    { boxShadow: '0 0 0 6px transparent' }
  ], { duration: 380, easing: 'ease-out' });
}

byId('dismiss-toast').addEventListener('click', () => {
  const id = undoChange?.id;
  dismissToast();
  restoreRecordFocus(id, null);
});
undoButton.addEventListener('click', async () => {
  if (!undoChange || savePending || undoPending || threadPending) return;
  const change = undoChange;
  undoPending = true;
  undoButton.disabled = true;
  byId('dismiss-toast').disabled = true;
  byId('toast-message').textContent = 'Undoing change…';
  writeEpoch += 1;
  const fields = change.collection === 'listings' ? listingsFields : conversationFields;
  const data = Object.fromEntries(fields.map(({ name }) => [name, change.original[name]]));
  const { id } = change;
  try {
    const result = await api(change.collection + '/' + id, {
      method: 'PUT', key: change.key, version: change.version, data
    });
    acceptWorkspace(result);
    restoreRecordFocus(id, null);
    showSaveToast('Change undone.');
  } catch (error) {
    const superseded = error.status === 412;
    if (superseded) restoreRecordFocus(id, null);
    showSaveToast(superseded ? 'This record changed elsewhere. Undo was skipped.' : error.message, superseded ? undefined : change, false);
    if (!superseded) queueMicrotask(() => undoButton.focus());
  } finally {
    undoPending = false;
    undoButton.disabled = false;
    byId('dismiss-toast').disabled = false;
    refreshWorkspace();
  }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (savePending || undoPending || threadPending || checkingSave) return;
  if (photoPreparing) {
    const opened = editing;
    checkingSave = true;
    await photoPreparing;
    checkingSave = false;
    if (editing !== opened || !editor.open) return;
  }
  const invalidPhoto = form.querySelector('input[type=file][aria-invalid=true]');
  if (invalidPhoto) {
    invalidPhoto.focus();
    return;
  }
  const { collection, id, original, trigger } = editing;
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
    const coAgents = form.elements.namedItem('coAgentIds');
    if (coAgents && !coAgents.disabled) data.coAgentIds = [...coAgents.selectedOptions].map(option => option.value);
  }

  // A feature may ask one question before a record is saved, and do something once it is.
  let afterSave = [];
  const checking = saveCheck(collection === 'listings' ? 'listing' : 'conversation', { data, row: original });
  if (checking) {
    checkingSave = true;
    try { afterSave = await checking; }
    catch (error) { showEditorError(error.message); return; }
    finally { checkingSave = false; }
    if (!afterSave || !editor.open) return;
  }

  const previous = workspace;
  const optimistic = Boolean(id && photoChange === undefined);
  const recordName = collection === 'listings' ? 'listing' : 'conversation';
  const feedback = byId('save-feedback');
  const done = SylonUI.beginButton(byId('save-record'));
  if (!done) return;
  writeEpoch += 1;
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
    const body = JSON.stringify(data);
    if (editing.request?.body !== body) editing.request = { body, key: crypto.randomUUID() };
    const result = await api(collection + (id ? '/' + id : ''), {
      method: id ? 'PUT' : 'POST', version: original?.version, ...editing.request
    });
    pendingRecordId = undefined;
    const focusWasRecord = document.activeElement.dataset.id === id || editor.open;
    const confirmation = done(recordName === 'listing' ? 'Listing saved.' : 'Conversation saved.');
    acceptWorkspace(result, true);
    if (editor.open) await confirmation;
    if (editor.open) editor.close();
    if (focusWasRecord) restoreRecordFocus(id, trigger);
    const saved = id && (result.record?.id === id ? result.record : workspace[collection].find(row => row.id === id));
    const change = optimistic && saved?.version === result.savedVersion && saved.version !== original.version
      ? { collection, id, version: saved.version, original, key: crypto.randomUUID() }
      : undefined;
    clearPhotoPreview();
    editing = undefined;
    showSaveToast(recordName[0].toUpperCase() + recordName.slice(1) + ' saved.', change);
    for (const step of afterSave) await Promise.resolve(step(result.record)).catch(problem => SylonUI.toast(problem.message));
  } catch (error) {
    done();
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
    if (error.status === 412) Promise.resolve(refreshPending).then(refreshWorkspace);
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
  editing = undefined;
}
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', cancelEditor);
editor.addEventListener('cancel', event => {
  event.preventDefault();
  if (!savePending) cancelEditor();
});

function renderAssistantWork() {
  const { overview, calendar, tasksDue, whatsappThreads } = workspace;
  if (!overview) return;
  const followUps = overview.followUps.filter(row => row.priority !== 'later').map(row => ({
    title: row.contact,
    note: (row.priority === 'overdue' ? 'Overdue' : 'Due today') + ' · ' + row.nextAction,
    href: '#inbox/logged/' + row.conversationId
  }));
  const handoffs = whatsappThreads.filter(row => !row.excluded && row.handoff?.status === 'waiting' && !row.handoff.manual)
    .map(row => ({ title: row.contact, note: row.handoff.title || 'WhatsApp handoff', href: '#inbox/' + row.id }));
  const tasks = tasksDue.filter(row => (row.due && row.due <= overview.today) || row.priority === 'Urgent')
    .map(row => ({ title: row.title, note: row.due && row.due < overview.today ? 'Overdue task' : row.kind, href: '#tasks/' + row.id }));
  const day = calendar.filter(row => row.date === overview.today && row.status === 'Scheduled')
    .sort((a, b) => a.time.localeCompare(b.time))
    .map(row => ({ title: row.title, note: row.time + ' · ' + row.kind, href: '#calendar/' + row.id }));
  const activityRoute = { whatsapp: 'inbox', tasks: 'tasks', deals: 'deals', calendar: 'calendar', assistant: 'inbox/logged' };
  const recent = overview.activity.map(event => ({
    title: activityLabel(event) + (event.contact ? ' · ' + event.contact : ''),
    note: activityDate.format(new Date(event.createdAt)),
    href: event.recordId && activityRoute[event.source] ? '#' + activityRoute[event.source] + '/' + event.recordId : '#activity'
  }));
  const groups = [
    ['attention', [...handoffs, ...followUps, ...tasks], 'You’re caught up on scheduled follow-ups and urgent work.'],
    ['calendar', day, 'Nothing scheduled for today.'],
    ['activity', recent, 'Workspace activity will appear here.']
  ];
  for (const [name, items, empty] of groups) {
    const list = byId('assistant-' + name);
    // Keep an open work link focusable during a background refresh.
    if (list.contains(document.activeElement)) continue;
    list.replaceChildren(...items.slice(0, 4).map(({ title, note, href }) => {
      const item = element('li');
      const link = element('a', 'record');
      link.href = href;
      const text = element('span', 'record-main');
      text.append(element('strong', 'record-title', title), element('span', 'record-detail', note));
      link.append(text);
      item.append(link);
      return item;
    }));
    const message = byId('assistant-' + name + '-empty');
    message.textContent = empty;
    message.hidden = items.length > 0;
  }
}

function renderBrainStatus() {
  const status = workspace.brainStatus;
  if (!status) return;
  const usesLocalRecords = status.demo === true || status.local === true;
  byId('assistant-status').textContent = status.deviceRequired&&!window.sylonLocalAI?'Local AI requires the Sylon desktop app': status.hosted && status.connected ? status.model+' · Cloud AI' : status.connected && status.local ? status.model + ' · On this computer' :
    status.connected ? 'AI enabled · Approved WhatsApp work chats' :
    status.local && status.enabled ? 'Local AI unavailable · Check LM Studio' :
    status.local ? 'Saved records and reply templates' :
    status.demo ? 'Demo mode · Saved records and reply templates' : 'AI model not connected';
  byId('assistant-scope').textContent = status.deviceRequired&&!window.sylonLocalAI?'Manage your shared records here. For AI, open Sylon on a Mac or Windows computer with LM Studio.': status.hosted || status.local && status.enabled ? 'Ask about your allowed contacts, listings, conversations, tasks, appointments and deals.' :
    usesLocalRecords ? 'Ask about the listings and conversations in your workspace.' :
    'Ask a question about your approved WhatsApp work chats.';
  if (!usesLocalRecords) {
    const labels = ['What happened over the weekend?', 'Which enquiries need a reply?', 'What commitments did I make?'];
    document.querySelectorAll('[data-prompt]').forEach((button, index) => {
      button.textContent = labels[index];
      button.dataset.prompt = labels[index];
    });
  }
  if(status.local===true)localAIUI.update(status);
}

function showMessage(role, text, sources = []) {
  const message = element('p', 'message');
  message.dataset.role = role === 'You' ? 'you' : 'assistant';
  message.append(element('span', 'message-label', role), document.createTextNode(text));
  if (sources.length) {
    const links = element('span', 'message-sources');
    for (const source of sources) {
      const button = element('button', 'sylon-btn button secondary', source.contact);
      button.type = 'button';
      button.setAttribute('aria-label', 'Open source ' + source.contact);
      button.addEventListener('click', () => {
        if (source.threadId) return reviewThread(source.threadId);
        const allowed = ['overview', 'listings', 'people', 'leads', 'inbox', 'calendar', 'tasks', 'deals', 'inbox/logged'];
        if (!allowed.includes(source.page)) return;
        const path = '#' + source.page + (source.recordId ? '/' + encodeURIComponent(source.recordId) : '');
        if (location.hash === path) navigate();
        else location.hash = path;
      });
      links.append(button);
    }
    message.append(links);
  }
  const log = byId('assistant-log');
  log.append(message);
  log.scrollTop = log.scrollHeight;
}

const question = byId('question');
const send = byId('assistant-form').querySelector('button');
const prompts = document.querySelectorAll('[data-prompt]');

async function ask(value) {
  if (!value || answerPending) return;
  const done = SylonUI.beginButton(send);
  if (!done) return;
  answerPending = true;
  for (const button of prompts) button.disabled = true;
  showMessage('You', value);
  byId('notification').textContent = 'Sylon is checking your workspace.';
  try {
    const requestEpoch=assistantEpoch;
    const result = await api('assistant', { method: 'POST', data: { question: value, previousSources: lastAnswerSources } });
    if(requestEpoch!==assistantEpoch)throw new Error('Your workspace changed. Ask again.');
    showMessage('Sylon', result.answer, result.sources);
    lastAnswerSources = (result.sources ?? []).map(source => source.key ?? source.threadId).filter(Boolean);
    if (result.draftPrepared) await Promise.resolve(refreshPending).then(refreshWorkspace);
    done('Sylon replied.');
  } catch (error) {
    done();
    showMessage('Sylon', 'Could not answer. ' + error.message);
  } finally {
    await refreshWorkspace()?.catch(() => {});
    answerPending = false;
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
  if (pilotSession) key += ':' + pilotSession.workspaces[0].id;
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    // The workspace still works when browser storage is unavailable.
  }
}

// Overview keeps its lists short, with the rest one press away. Returns the rows to show now.
function shortList(button, rows, limit, total) {
  const open = button.getAttribute('aria-expanded') === 'true';
  button.hidden = rows.length <= limit;
  button.textContent = open ? 'Show fewer' : rows.length < total ? 'Show ' + rows.length + ' of ' + total : 'Show all ' + total;
  return open ? rows : rows.slice(0, limit);
}
for (const [id, redraw] of [['urgent-followup-more', () => render()], ['overview-tasks-more', () => workUI.overview(workspace, shortList)]]) {
  byId(id).addEventListener('click', event => {
    const button = event.currentTarget;
    button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
    redraw();
  });
}
// On a phone today's appointments come before the tasks. They move in the page itself, so reading and Tab order match.
const narrow = matchMedia('(max-width: 830px)');
function placeAppointments() {
  if (narrow.matches) byId('overview-tasks-panel').before(byId('overview-appointments'));
  else document.querySelector('.overview-side').append(byId('overview-appointments'));
}
narrow.addEventListener('change', placeAppointments);
placeAppointments();
const appearance = setupAppearance(preference);
setupConnectionSettings();
setupBackup();
// The browser leaves a half hidden field where it is when it gets focus: lift it clear of the Save bar.
document.addEventListener('focusin', event => {
  const field = event.target;
  const foot = field.closest?.('dialog')?.querySelector('.form-foot');
  if (!foot || foot.contains(field) || !field.closest('form')?.contains(foot)) return;
  requestAnimationFrame(() => {
    if (field.getBoundingClientRect().bottom > foot.getBoundingClientRect().top) field.scrollIntoView({ block: 'nearest' });
  });
});
const notificationSettings = setupNotificationSettings({ api });
const desktopSettings = setupDesktopSettings({ api, async changed() {
  await Promise.resolve(refreshPending).catch(() => {});
  await refreshWorkspace();
  navigate();
} });
let currentSession;
// Controls a role may not use stay hidden (F6: each carries data-can with the action it needs). The server refuses them too.
function applyPermissions(session) {
  for (const control of document.querySelectorAll('[data-can]')) control.hidden = !SylonUI.can(session, control.dataset.can);
}
// Overview: a short getting started list, ticked from the workspace's own records until it is done or hidden.
// Someone working alone adds their first records; an agency's owner and admins set the team up.
const setupKey = () => 'sylon-setup-hidden-' + (currentSession?.workspace?.id ?? '');
function setupSteps() {
  if (!currentSession) return [];
  const manages = SylonUI.can(currentSession, 'channel.settings');
  if (currentSession.workspace?.kind === 'agency') return manages ? ['team', 'whatsapp', 'ai'] : [];
  return ['listing', 'contact', 'enquiry', ...(currentSession.mode === 'pilot' && manages ? ['whatsapp', 'ai'] : [])];
}
function renderSetupChecklist() {
  const list = byId('setup-checklist');
  let hidden = false;
  try { hidden = localStorage.getItem(setupKey()) === 'yes'; } catch {}
  const steps = setupSteps();
  const done = { ...workspace?.started, whatsapp: Boolean(workspace?.whatsappStatus?.connected), ai: Boolean(workspace?.brainStatus?.enabled) };
  for (const item of list.querySelectorAll('[data-step]')) {
    item.hidden = !steps.includes(item.dataset.step);
    item.toggleAttribute('data-done', Boolean(done[item.dataset.step]));
  }
  list.hidden = !workspace?.started || hidden || !steps.length || steps.every(step => done[step]);
  examplesUI.render(workspace);
}
byId('channels-preference-open').addEventListener('click', () => {
  byId('appearance-dialog').close();
  byId('inbox-channels').click();
});
byId('setup-checklist-hide').addEventListener('click', () => {
  try { localStorage.setItem(setupKey(), 'yes'); } catch {}
  byId('setup-checklist').hidden = true;
  byId('overview-title').focus();
});
byId('setup-checklist').addEventListener('click', event => {
  const step = event.target.closest('[data-step-open]')?.dataset.stepOpen;
  if (step === 'listing') openEditor('listings', null, event.target);
  if (step === 'contact') location.hash = '#people';
  if (step === 'enquiry') byId('overview-enquiry').click();
  if (step === 'team') location.hash = '#agency';
  if (step === 'whatsapp') { location.hash = '#inbox'; byId('inbox-channels').click(); }
  if (step === 'ai') aiConfig.open();
});
const channels = setupChannels({ api, getWorkspace: () => workspace, getSession: () => currentSession, refresh: () => refreshWorkspace() });
const aiConfig = setupAIConfig({ api, getWorkspace: () => workspace, refresh: () => refreshWorkspace() });
const localAIUI = setupLocalAI({ api, openAI: () => aiConfig.open(), onStatus(status) {
  deviceAIStatus=status;
  if (workspace && (status?.enabled || !(workspace.brainStatus?.hosted && workspace.brainStatus.enabled))) { workspace.brainStatus = status; renderBrainStatus(); }
  void aiConfig.localChanged(status);
} });
const themeSwitch = byId('theme-switch');
function applyTheme(theme) {
  const light = theme === 'light' || (!theme && matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  syncThemeSwitch(light);
}
function syncThemeSwitch(light) {
  themeSwitch.setAttribute('aria-pressed', String(light));
  themeSwitch.setAttribute('aria-label', light ? 'Dark theme' : 'Light theme');
  themeSwitch.title = light ? 'Switch to dark theme' : 'Switch to light theme';
  byId('theme-current').textContent = light ? 'Light' : 'Dark';
  document.querySelector('meta[name="theme-color"]').content = light ? '#f7f7f7' : '#000000';
  window.sylonDesktop?.titleBar?.(light).catch?.(() => {});
}
applyTheme(preference('sylon-theme'));

// Segmented controls (Leads/Contacts, Day/Week/Month, Records): one pill slides to the selected option.
function slidePill(group) {
  const pill = document.createElement('span');
  pill.className = 'mode-pill';
  pill.setAttribute('aria-hidden', 'true');
  group.prepend(pill);
  group.dataset.pill = '';
  const place = () => {
    const on = group.querySelector('[aria-current], [aria-pressed="true"]');
    if (!on || !group.offsetParent) return;
    group.style.setProperty('--pill-x', on.offsetLeft + 'px');
    group.style.setProperty('--pill-y', on.offsetTop + 'px');
    group.style.setProperty('--pill-w', on.offsetWidth + 'px');
    group.style.setProperty('--pill-h', on.offsetHeight + 'px');
    if (!group.hasAttribute('data-pill-ready')) requestAnimationFrame(() => requestAnimationFrame(() => { group.dataset.pillReady = ''; }));
  };
  new MutationObserver(place).observe(group, { subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-current'] });
  new ResizeObserver(place).observe(group);
  place();
}
for (const group of document.querySelectorAll('.workspace-modes')) slidePill(group);
document.documentElement.addEventListener('sylon-theme', event => syncThemeSwitch(event.detail.theme === 'light'));
themeSwitch.addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  SylonUI.setTheme(theme, themeSwitch);
  preference('sylon-theme', theme);
});

// Features (record-sections.js): sections and pages reach the app through this.
configureSections({ api, session: () => currentSession, openSettings: (section, closed) => memberSheet.openSetting(section, closed), async changed() {
  await Promise.resolve(refreshPending).catch(() => {});
  await refreshWorkspace();
} });
const memberSheet = setupMemberSheet({ dialog: byId('member-dialog'), menuItem: byId('my-details'),
  self: () => ({ id: pilotSession?.account.id ?? 'local', name: pilotSession?.account.name ?? 'You', role: pilotSession?.workspace?.role ?? 'principal' }) });
const reminders = setupReminders({ api, openMember: member => memberSheet.open(member ?? { id: pilotSession?.account.id ?? 'local', name: 'You' }) });
// A page a feature registers gets its own view, drawn each time it is opened, and a sidebar link. Pages in the
// "records" group share one "Records" link and a row of tabs, in the order they are registered to show.
function sidebarLink(name, text, icon) {
  const link = featureElement('a', '', text);
  link.href = '#' + name;
  link.dataset.page = name;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#' + icon);
  svg.append(use);
  link.prepend(svg);
  byId('reminders-nav').parentElement.append(link);
  return link;
}
function installFeaturePages() {
  for (const page of registeredPages()) {
    if (Object.hasOwn(pages, page.name) || (page.visible && !page.visible(context('page')))) continue;
    pages[page.name] = page.title;
    if (!page.group) sidebarLink(page.name, page.label ?? page.title, page.icon ?? 'icon-reports');
    const view = featureElement('section');
    view.dataset.view = page.name;
    view.hidden = true;
    const heading = featureElement('div', 'page-heading sylon-grain');
    const title = featureElement('h1', '', page.group ? 'Records' : page.title);
    title.id = page.name + '-title';
    title.tabIndex = -1;
    // The tabs share one heading; a screen reader still hears which of them this is.
    if (page.group) title.append(featureElement('span', 'sr-only', ': ' + page.title));
    heading.append(featureElement('div'));
    heading.firstChild.append(title);
    if (page.group) heading.firstChild.append(featureElement('p', '', 'What has been recorded, in one place.'));
    view.setAttribute('aria-labelledby', title.id);
    const body = featureElement('div', 'feature-page');
    keepFocus(body);
    view.append(heading, body);
    document.querySelector('[data-view="reminders"]').after(view);
  }
  installRecordTabs();
}
function installRecordTabs() {
  const tabs = registeredPages().filter(page => page.group === 'records' && Object.hasOwn(pages, page.name));
  if (!tabs.length) return;
  const link = document.querySelector('a[data-page="records"]') ?? sidebarLink('records', 'Records', 'icon-records');
  link.href = '#' + tabs[0].name;
  for (const { name } of tabs) {
    const view = document.querySelector('[data-view="' + name + '"]');
    view.querySelector('.record-tabs')?.remove();
    if (tabs.length < 2) continue;
    const row = featureElement('div', 'workspace-modes record-tabs');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Records views');
    row.append(...tabs.map(tab => {
      const anchor = featureElement('a', '', tab.label ?? tab.title);
      anchor.href = '#' + tab.name;
      if (tab.name === name) anchor.setAttribute('aria-current', 'page');
      return anchor;
    }));
    view.querySelector('.page-heading').after(row);
    slidePill(row);
  }
}
let featurePageRequest = 0;
async function showFeaturePage(name, id) {
  const page = registeredPages().find(row => row.name === name);
  if (!page) return;
  const request = ++featurePageRequest;
  const body = document.querySelector('[data-view="' + name + '"] .feature-page');
  const ctx = { ...context('page', undefined, { id }), refresh: () => showFeaturePage(name, id) };
  const target = featureElement('div', 'feature-page');
  try { await page.render(target, ctx, id); }
  catch (error) { target.replaceChildren(featureElement('p', 'notice error', error.message)); }
  if (request === featurePageRequest) body.replaceChildren(...target.childNodes);
}

// Each member's remembered list filters and the people they can narrow lists to (F7).
const filters = setupSavedFilters({ api });
const pilotFeatures = setupPilotFeatures({
  api,
  filters,
  accountId: () => currentSession?.account?.id ?? '',
  getWorkspace: () => workspace,
  canEditAppointments: () => SylonUI.can(currentSession, 'appointment.edit'),
  openSource(event) {
    if (event.source === 'whatsapp') location.hash = '#inbox/' + event.recordId;
    else if (['tasks', 'deals', 'calendar'].includes(event.source)) location.hash = '#' + (event.source === 'calendar' ? 'calendar' : event.source) + '/' + event.recordId;
    else linkedRow('conversations', event.recordId).then(conversation => { if (conversation) openConversation(conversation); });
  },
  async write(path, options) {
    if (threadPending || undoPending || savePending) throw new Error('Another change is saving. Try again shortly.');
    threadPending = true;
    writeEpoch += 1;
    try {
      acceptWorkspace(await api(path, options));
    } finally {
      threadPending = false;
    }
  }
});
const updateConnection = () => { byId('connection-warning').hidden = navigator.onLine || document.documentElement.hasAttribute('data-desktop'); };
window.addEventListener('online', () => { updateConnection(); if (workspace) refreshWorkspace(); });
window.addEventListener('offline', updateConnection);
updateConnection();

const feedbackUI = setupFeedback({ version: () => byId('app-version').textContent });
const phoneUI = setupPhone({ session: () => currentSession });
const examplesUI = setupExamples({ api, session: () => currentSession, async changed() {
  await Promise.resolve(refreshPending).catch(() => {});
  await refreshWorkspace();
  navigate();
  await leadUI.refresh();
} });
const workspaceTour = setupWorkspaceTour({
  // The tour shows real pages, so they load their records: the address follows, and goes back when it ends.
  navigate(page, hash) {
    activeTransition?.skipTransition();
    history.replaceState(history.state, '', page ? '#' + page : hash || '#overview');
    navigate();
  },
  persona: () => currentSession?.workspace?.kind !== 'agency' ? 'solo'
    : currentSession.workspace.role === 'read-only' ? 'readonly' : SylonUI.can(currentSession, 'channel.settings') ? 'owner' : 'agent',
  feedback: () => feedbackUI.open(),
  preference,
  canStart: () => !savePending && !undoPending && !threadPending,
  restoreFocus() {
    (profileToggle.getClientRects().length ? profileToggle : navToggle).focus({ preventScroll: true });
  }
});
byId('profile-menu').addEventListener('sylon-change', event => {
  if (event.detail.value === 'preferences') appearance.open();
  if (event.detail.value === 'feedback') feedbackUI.open();
  if (event.detail.value === 'tour') {
    setNavOpen(false);
    workspaceTour.start();
  }
});

byId('today').textContent = longDate.format(new Date());
// Profile menu footer: the installed app's version on desktop, the server's version in a browser.
async function showAppVersion() {
  const target = byId('app-version');
  if (!target) return;
  try {
    const desktop = await window.sylonDesktop?.version?.().catch(() => null);
    if (desktop) target.textContent = 'Sylon ' + desktop;
    else {
      const server = (await api('server')).version;
      if (!server) return;
      target.textContent = window.sylonDesktop ? 'Server ' + server : 'Sylon ' + server + ' · web';
    }
    target.hidden = false;
  } catch { /* the menu works without a version line */ }
}

window.addEventListener('hashchange', () => {
  // Email verification, reset and invite links are read once at start-up, so a link opened in an existing tab needs a fresh load.
  if (/^#(verify|invite|reset)=/.test(location.hash)) {
    location.reload();
    return;
  }
  workspaceTour.stopForNavigation();
  const apply = () => navigate(true);
  activeTransition?.skipTransition();
  const route = workspaceRoute();
  const visiblePage = document.querySelector('[data-view]:not([hidden])')?.dataset.view;
  const recordNavigation = route.id || route.loggedId || (route.page || 'overview') === visiblePage;
  if (route.page === 'alerts' || !document.startViewTransition || reducedMotion.matches || recordNavigation || document.querySelector('dialog[open]') || location.hash === '#main') {
    apply();
    return;
  }
  const transition = document.startViewTransition(apply);
  transition.ready.catch(() => {});
  activeTransition = transition;
  transition.finished.catch(() => {}).then(() => {
    if (activeTransition === transition) activeTransition = undefined;
  });
});
const alertsUI = setupAlertCentre({ api, live, async changed() {
  await Promise.resolve(refreshPending).catch(() => {});
  await refreshWorkspace();
  await workUI.refresh();
} });
const workflowsUI = setupWorkflows({ api, getWorkspace: () => workspace });
const workUI = setupWork({ api, filters, getWorkspace: () => workspace, changed: refreshWorkspace, openAppointment: pilotFeatures.openAppointment });
const crm = setupCRM({ api, filters, getWorkspace: () => workspace, restartSession, onChanged: refreshWorkspace,
  startWork: workUI.start, nextContact: workUI.nextContact, showRecap: workflowsUI.showRecap, openMember: memberSheet.open });
setupImport({ api, async onImported(kind) {
  await refreshWorkspace();
  if (kind === 'listings') await loadListings();
  else await crm.reload();
} });
const leadUI = setupLeads({ api, filters, live, getWorkspace: () => workspace, onChanged: refreshWorkspace, startWork: workUI.start,
  openAppointment: pilotFeatures.openAppointment, refreshRecommendations: workUI.loadRecommendations });
const inboxUI = setupInbox({ api, filters, live, getWorkspace: () => workspace, onChanged: refreshWorkspace, openWhatsApp: reviewThread, startWork: workUI.start, openAppointment: pilotFeatures.openAppointment });
const session = await setupAccountScreen(api);
if(!session) await finishDesktopLaunch();
if (session) {
  pilotSession = session.mode === 'pilot' ? session : undefined;
  updateConnection();
  crm.setSession(session);
  leadUI.setSession(session);
  inboxUI.setSession(session);
  workUI.setSession(session);
  workflowsUI.setSession(session);
  alertsUI.setSession(session);
  localAIUI.setSession(session);
  aiConfig.setSession(session);
  currentSession = session;
  applyPermissions(session);
  setupLeaving(api, session);
  setupHandOver(api, session, live);
  installFeaturePages();
  onRegister(installFeaturePages);
  memberSheet.update();
  phoneUI.setSession();
  desktopSettings.setSession(session);
  notificationSettings.setSession(session);
  live.start(session);
  void showAppVersion();
  applyTheme(preference('sylon-theme'));
  appearance.restore();
  navigate();
  const cachedWorkspace = pilotSession ? undefined : readCachedWorkspace();
  if (cachedWorkspace) acceptWorkspace(cachedWorkspace);
  else byId('notification').textContent = 'Loading workspace.';
  await refreshWorkspace();
  await finishDesktopLaunch();
  const route = workspaceRoute();
  openLinkedRecord(route.page, route.id, route.loggedId);
  byId('notification').textContent = '';
  if (workspace) workspaceTour.startOnFirstVisit();
  if (pilotSession) {
    const remaining = new Date(pilotSession.expiresAt).getTime() - Date.now();
    setTimeout(restartSession, Math.max(0, remaining));
  }
  window.addEventListener('focus', refreshWorkspace);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshWorkspace();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && pilotSession) restartSession();
  });
} else await finishDesktopLaunch();
