import { setupCalendar } from './calendar-view.js';
import { conversationPicker } from './contact-picker.js';
import { clearSections, mountSections } from './record-sections.js';

const byId = id => document.getElementById(id);
const types = {
  draft_prepared: 'Draft prepared', reply_sent: 'Accepted by WhatsApp', reply_delivered: 'Delivered',
  reply_failed: 'Delivery failed', reply_unconfirmed: 'Send unconfirmed', handoff: 'Handed to agent',
  takeover: 'Agent took over', resolved: 'Marked handled', task_completed: 'Task completed', deal_won: 'Deal won', viewing_completed: 'Viewing completed',
  conversation_logged: 'Conversation logged', principal_changed: 'Principal changed'
};

// New appointments start at the next free hour today (09:00 if earlier),
// or 09:00 tomorrow once the working day is over, instead of a time that has passed.
function nextSlot(today, now = new Date()) {
  if (!today) return { date: '', time: '09:00' };
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Johannesburg' }).format(now)) + 1;
  if (hour <= 9) return { date: today, time: '09:00' };
  if (hour <= 18) return { date: today, time: String(hour).padStart(2, '0') + ':00' };
  const next = new Date(today + 'T12:00:00Z'); next.setUTCDate(next.getUTCDate() + 1);
  return { date: next.toISOString().slice(0, 10), time: '09:00' };
}

export function activityLabel(event) {
  return types[event.type] ?? 'Workspace activity';
}

// Who did it: the member's name from the server, or the older label on events saved before F4.
export function actorLabel(event) {
  return event.actorName ?? (event.actor === 'agent' ? 'Agent' : event.actor === 'sylon' ? 'Sylon' : '');
}

const count = (value, one, many) => value + ' ' + (value === 1 ? one : many);

const dayFormat = new Intl.DateTimeFormat('en-ZA', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Africa/Johannesburg' });
const dateTime = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });

function itemButton(title, detail, action) {
  const li = document.createElement('li');
  const control = document.createElement(action ? 'button' : 'div');
  control.className = 'record';
  const main = document.createElement('span');
  main.className = 'record-main';
  const label = document.createElement('strong');
  label.textContent = title;
  const secondary = document.createElement('span');
  secondary.className = 'record-detail';
  secondary.textContent = detail;
  main.append(label, secondary);
  control.append(main);
  if (action) {
    control.type = 'button';
    control.addEventListener('click', action);
  }
  li.append(control);
  return li;
}

function localDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function setupPilotFeatures({ api, write, getWorkspace, openSource, canEditAppointments = () => true, filters: savedFilters, accountId = () => '' }) {
  const editor = byId('agenda-editor');
  const form = byId('agenda-form');
  const save = form.querySelector('[type=submit]');
  const appointmentDownload = byId('agenda-download');
  const appointmentError = byId('agenda-error');
  const appointmentCancel = byId('appointment-cancel');
  const appointmentLinks = byId('appointment-links');
  const appointmentOptions = byId('appointment-options');
  const calendar = setupCalendar({ api, openAppointment, filters: savedFilters });
  const ownerField = byId('agenda-owner-field');
  const fields = ['title', 'date', 'time', 'duration', 'kind', 'status', 'listingId', 'conversationId'];
  let editing;
  let pending = false;
  let attempt;

  function openAppointment(row = {}) {
    const state = getWorkspace();
    if (!state || editor.open) return;
    editing = row;
    attempt = null;
    const { listings, conversations } = state;
    form.reset();
    appointmentOptions.open = false;
    form.elements.listingId.replaceChildren(new Option('No listing', ''), ...listings.map(item => new Option(item.title, item.id)));
    const chosen = row.conversationId ? conversations.find(item => item.id === row.conversationId) : undefined;
    form.elements.conversationId.replaceChildren(new Option('No conversation', ''),
      ...(row.conversationId ? [new Option(chosen?.contact ?? '', row.conversationId)] : []));
    const values = { ...nextSlot(state.overview?.today ?? ''), duration: 30, kind: 'Viewing', status: 'Scheduled', ...row };
    for (const name of fields) {
      form.elements[name].value = values[name] ?? '';
    }
    // Read-only members see an appointment's details and links but cannot change it (F6).
    const editable = canEditAppointments();
    for (const control of form.querySelectorAll('input, select, textarea')) control.disabled = !editable;
    save.hidden = !editable;
    // Managers book for someone else (F7): anyone they may give work to. Agents book for themselves.
    const people = savedFilters?.agents() ?? [];
    const owner = form.elements.ownerId;
    const choices = [...(row.id && !row.ownerId ? [['', 'No one (shared)']] : []), ...people.map(person => [person.id, person.name])];
    if (row.ownerId && !people.some(person => person.id === row.ownerId)) choices.push([row.ownerId, 'Current agent']);
    owner.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
    owner.value = row.id ? row.ownerId ?? '' : row.ownerId || accountId();
    ownerField.hidden = !editable || people.length < 2;
    owner.disabled = ownerField.hidden;
    byId('agenda-editor-title').textContent = row.id ? (editable ? 'Edit appointment' : 'Appointment') : 'New appointment';
    appointmentDownload.hidden = !row.id;
    appointmentCancel.hidden = !editable || !row.id || row.status === 'Cancelled';
    const linkedConversation = conversations.find(item => item.id === row.conversationId);
    const linkedContact = row.contactId || linkedConversation?.contactId;
    const links = [
      ['Open listing', 'listings', row.listingId],
      ['Open conversation', 'inbox/logged', row.conversationId],
      ['Open contact', 'people', linkedContact],
      ['Open WhatsApp thread', 'inbox', row.threadId],
      ['Open deal', 'deals', row.dealId],
      ['Open enquiry', 'leads', row.leadId]
    ].flatMap(([label, page, id]) => {
      if (!id) return [];
      const link = document.createElement('a');
      link.href = '#' + page + '/' + id;
      link.textContent = label;
      return [link];
    });
    appointmentLinks.replaceChildren(...links);
    appointmentLinks.hidden = !links.length;
    appointmentError.hidden = true;
    conversationPicker(form.elements.conversationId, api);
    if (row.id) mountSections(byId('agenda-sections'), 'appointment', row);
    else clearSections(byId('agenda-sections'));
    editor.showModal();
    form.elements.title.focus();
  }

  function dismissAppointment() {
    editor.close();
    if (/^#(?:agenda|calendar)\//.test(location.hash)) window.history.replaceState(null, '', '#calendar');
    calendar.render();
  }
  appointmentLinks.addEventListener('click', event => { if (event.target.closest('a')) dismissAppointment(); });
  appointmentOptions.addEventListener('invalid', () => { appointmentOptions.open = true; }, true);
  byId('agenda-close').addEventListener('click', () => { if (!pending) dismissAppointment(); });
  editor.addEventListener('cancel', event => { event.preventDefault(); if (!pending) dismissAppointment(); });
  async function saveAppointment(trigger, cancelled = false) {
    if (pending) return;
    const data = cancelled ? Object.fromEntries(fields.map(name => [name, editing[name] ?? ''])) : Object.fromEntries(new FormData(form));
    data.duration = Number(data.duration);
    if (cancelled) data.status = 'Cancelled';
    for (const key of ['leadId', 'threadId', 'dealId', 'contactId']) if (editing[key]) data[key] = editing[key];
    const body = JSON.stringify(data);
    if (attempt?.body !== body) attempt = { body, key: crypto.randomUUID() };
    const done = SylonUI.beginButton(trigger);
    if (!done) return;
    pending = true;
    for (const control of form.elements) if (control !== trigger) control.disabled = true;
    appointmentError.hidden = true;
    try {
      await write(editing.id ? 'calendar/' + editing.id : 'calendar', {
        method: editing.id ? 'PUT' : 'POST', version: editing.version, ...attempt
      });
      const message = cancelled ? 'Appointment cancelled.' : 'Appointment saved.';
      await done(message);
      if (!byId('agenda-title').closest('[data-view]').hidden) calendar.goTo(data.date);
      dismissAppointment();
      byId('notification').textContent = message;
      if (document.activeElement === document.body) byId('agenda-title').focus({ preventScroll: true });
    } catch (error) {
      appointmentError.textContent = error.message;
      appointmentError.hidden = false;
    } finally {
      for (const control of form.elements) control.disabled = false;
      done();
      pending = false;
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    saveAppointment(save);
  });
  appointmentCancel.addEventListener('click', () => {
    if (!pending && confirm('Cancel this appointment?')) saveAppointment(appointmentCancel, true);
  });
  appointmentDownload.addEventListener('click', async () => {
    appointmentDownload.disabled = true;
    try {
      localDownload(await api('calendar/' + editing.id + '.ics', { download: true }), 'sylon-appointment.ics');
      byId('notification').textContent = 'Calendar file downloaded.';
    } catch (error) {
      appointmentError.textContent = error.message;
      appointmentError.hidden = false;
    } finally {
      appointmentDownload.disabled = false;
    }
  });

  const filters = byId('history-filters');
  const summary = byId('history-summary');
  const previous = byId('history-prev');
  const next = byId('history-next');
  const exportButton = byId('history-download');
  let applied = new URLSearchParams();
  let activePage = 1;
  let requestId = 0;
  for (const [type, label] of Object.entries(types)) byId('history-type').append(new Option(label, type));

  const catchupLabels = { urgent: 'Urgent handoff', handoff: 'Waiting for an agent', draft: 'Draft waiting', incoming: 'New reply', owned: 'Agent handling' };
  const recapLabels = {
    reply_sent: 'Accepted', reply_delivered: 'Delivered', reply_failed: 'Failed',
    reply_unconfirmed: 'Unconfirmed', draft_prepared: 'Drafts prepared', handoff: 'Handed over', resolved: 'Marked handled'
  };
  const time = value => Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : '';
  let catchupRequest = 0;
  let appliedExport = false;
  let exporting = false;

  function showActivity() {
    if (!requestId) {
      const today = getWorkspace()?.overview?.today;
      if (!today) return;
      const from = new Date(today + 'T12:00:00Z');
      from.setUTCDate(from.getUTCDate() - 6);
      filters.elements.from.value = from.toISOString().slice(0, 10);
      filters.elements.to.value = today;
      applied = new URLSearchParams(new FormData(filters));
    }
    history(activePage);
    loadCatchup();
  }

  function showExport(message = '') {
    const status = byId('history-export-status');
    status.textContent = message;
    status.hidden = !message;
  }

  function activityRow(event, state, linked = false) {
    const available = linked || event.available !== false;
    return itemButton([activityLabel(event), event.contact].filter(Boolean).join(' · '),
      [time(event.createdAt), event.channel, actorLabel(event)].filter(Boolean).join(' · '),
      available ? () => openSource(event) : undefined);
  }

  async function loadCatchup(query = applied) {
    const request = ++catchupRequest;
    const region = byId('catchup-open');
    const status = byId('catchup-status');
    const period = byId('catchup-period');
    const counts = byId('catchup-counts');
    const countNote = byId('catchup-count-note');
    const recent = byId('catchup-recent');
    try {
      const dates = new URLSearchParams([...query].filter(([key]) => key === 'from' || key === 'to'));
      const data = await api('catch-up?' + dates);
      if (request !== catchupRequest || document.querySelector('[data-view="activity"]').hidden) return;
      const inbox = data.inbox.map(row => itemButton(row.name, [catchupLabels[row.kind], time(row.at)].filter(Boolean).join(' · '),
        () => { location.hash = '#inbox/' + row.id; }));
      const tasks = data.tasks.map(row => itemButton(row.title, (row.priority === 'Urgent' ? 'Urgent task' : 'Task') + ' · Due ' + row.due,
        () => { location.hash = '#tasks/' + row.id; }));
      const leads = data.leads.map(row => itemButton(row.name || 'Enquiry',
        [row.overdue ? 'Response overdue' : 'Open enquiry', row.due && 'Due ' + time(row.due)].filter(Boolean).join(' · '),
        () => { location.hash = '#leads/' + row.id; }));
      const priority = data.inbox.findIndex(row => row.kind !== 'urgent');
      const handoffs = priority < 0 ? inbox.length : priority;
      region.replaceChildren(...inbox.slice(0, handoffs), ...tasks, ...leads, ...inbox.slice(handoffs));
      status.textContent = region.children.length
        ? data.totals.inbox + ' chats · ' + data.totals.tasks + ' due tasks · ' + data.totals.leads + ' open enquiries'
        : 'No open work needs attention.';
      const state = getWorkspace();
      const day = value => dayFormat.format(new Date(value + 'T12:00:00Z'));
      const dateRange = data.period.from
        ? 'From ' + day(data.period.from) + (data.period.to ? ' through ' + day(data.period.to) : '')
        : data.period.to ? 'Through ' + day(data.period.to) : 'All dates';
      const connection = !state?.whatsappStatus?.connected ? 'WhatsApp inbox disconnected.' :
        data.latestMessageAt ? 'Last visible message ' + time(data.latestMessageAt) + '.' : 'No incoming messages visible yet.';
      period.textContent = [dateRange + '.', data.recent.length ? '' : 'No WhatsApp activity in this period.', connection].filter(Boolean).join(' ');
      countNote.hidden = !data.summary.some(row => row.type === 'reply_sent' && row.count) ||
        !data.summary.some(row => row.type === 'reply_delivered' && row.count);
      counts.replaceChildren(...data.summary.filter(row => row.count).map(row => {
        const control = document.createElement('button');
        control.type = 'button';
        control.className = 'button secondary';
        control.textContent = recapLabels[row.type] + ' · ' + row.count;
        control.addEventListener('click', () => {
          const filtered = new URLSearchParams(dates);
          filtered.set('type', row.type);
          filtered.set('scope', 'whatsapp');
          filters.elements.type.value = row.type;
          filters.elements.search.value = '';
          history(1, filtered);
          byId('history-title').scrollIntoView({ block: 'start' });
          byId('history-title').focus({ preventScroll: true });
        });
        return control;
      }));
      recent.replaceChildren(...data.recent.map(event => activityRow(event, state, true)));
    } catch (error) {
      if (request !== catchupRequest) return;
      region.replaceChildren();
      counts.replaceChildren();
      countNote.hidden = true;
      recent.replaceChildren();
      status.textContent = 'Could not refresh the catch-up. Apply filters to try again.';
      period.textContent = error.message;
    }
  }

  // The Agent filter lists the workspace's members and Sylon; a choice that is no longer listed falls back to all agents.
  function agentChoices(agents) {
    const select = byId('history-agent');
    const chosen = select.value;
    select.replaceChildren(new Option('All agents', ''), ...agents.map(row => new Option(row.name, row.id)));
    select.value = agents.some(row => row.id === chosen) ? chosen : '';
  }

  function showCounts(counts) {
    const status = byId('agent-counts-status');
    if (!counts) { status.textContent = ''; byId('agent-counts').replaceChildren(); return; }
    const day = value => dayFormat.format(new Date(value + 'T12:00:00Z'));
    byId('agent-counts').replaceChildren(...counts.rows.map(row => itemButton(row.name + ' · ' + day(row.day), [
      count(row.messagesSent, 'message sent', 'messages sent'), count(row.notesAndCalls, 'note or call logged', 'notes and calls logged'),
      count(row.tasksDone, 'task done', 'tasks done'), count(row.viewingsDone, 'viewing done', 'viewings done')
    ].join(' · '))));
    status.textContent = day(counts.from) + ' to ' + day(counts.to) + '.' +
      (counts.rows.length ? '' : ' No messages, notes, calls, tasks or viewings by agents in this period.');
  }

  async function history(page = 1, query = applied) {
    const id = ++requestId;
    summary.textContent = 'Loading activity…';
    appliedExport = false;
    exportButton.disabled = previous.disabled = next.disabled = true;
    showExport();
    try {
      const result = await api('activity?' + new URLSearchParams([...query, ['page', page]]));
      if (id !== requestId) return;
      const changed = applied.toString() !== query.toString();
      applied = query;
      activePage = page;
      const state = getWorkspace();
      byId('history-records').replaceChildren(...result.items.map(event => activityRow(event, state)));
      agentChoices(result.agents ?? []);
      showCounts(result.counts);
      summary.textContent = result.total ? result.total + (result.total === 1 ? ' event' : ' events') + ' · Page ' + page
        : 'No activity matched this period and filter.';
      previous.disabled = page === 1;
      next.disabled = page * result.pageSize >= result.total;
      appliedExport = result.total > 0;
      exportButton.disabled = exporting || !appliedExport;
      if (changed) loadCatchup(query);
    } catch (error) {
      if (id !== requestId) return;
      byId('history-records').replaceChildren();
      showCounts(null);
      summary.textContent = error.message;
    }
  }
  filters.addEventListener('submit', event => {
    event.preventDefault();
    history(1, new URLSearchParams(new FormData(filters)));
  });
  previous.addEventListener('click', () => history(activePage - 1));
  next.addEventListener('click', () => history(activePage + 1));
  byId('history-weekend').addEventListener('click', () => {
    const today = getWorkspace()?.overview?.today;
    if (!today) return;
    const saturday = new Date(today + 'T12:00:00Z');
    const offset = (saturday.getUTCDay() + 1) % 7;
    saturday.setUTCDate(saturday.getUTCDate() - (offset < 2 ? offset + 7 : offset));
    const sunday = new Date(saturday.getTime() + 86400000);
    filters.elements.from.value = saturday.toISOString().slice(0, 10);
    filters.elements.to.value = sunday.toISOString().slice(0, 10);
    filters.elements.type.value = '';
    filters.elements.search.value = '';
    history(1, new URLSearchParams(new FormData(filters)));
  });
  exportButton.addEventListener('click', async () => {
    exporting = true;
    exportButton.disabled = true;
    const id = requestId;
    showExport('Preparing activity CSV…');
    try {
      localDownload(await api('activity.csv?' + applied, { download: true }), 'sylon-activity.csv');
      if (id === requestId) showExport('Activity CSV ready. Check your downloads.');
    } catch (error) {
      if (id === requestId) showExport('Could not download the activity CSV. Try again. ' + error.message);
    } finally {
      exporting = false;
      exportButton.disabled = !appliedExport;
    }
  });

  const setup = byId('whatsapp-setup-dialog');
  const connect = byId('whatsapp-connect-form');
  const check = byId('whatsapp-setup-refresh');
  const coverage = byId('whatsapp-coverage');
  const disconnect = byId('whatsapp-disconnect');
  const setupError = byId('whatsapp-setup-error');
  let setupPending = false;

  function renderSetup(status) {
    byId('whatsapp-setup').hidden = !status?.pilot || byId('whatsapp-setup').dataset.manager === 'false';
    connect.hidden = !status?.configured || status.connected;
    check.hidden = !status?.connected;
    disconnect.hidden = !status?.connected;
    coverage.hidden = !status?.canEnableAuto || !status.lastReceivedAt;
    coverage.textContent = status?.autoReply ? 'Turn off routine replies' : 'Enable routine listing replies';
    byId('whatsapp-setup-state').textContent = !status?.configured ? 'Add your WhatsApp Business details from Meta to connect your work number.'
      : !status.connected ? 'Confirm your dedicated work number to start receiving new messages.'
      : status.lastReceivedAt ? 'Inbox verified. Last message received ' + dateTime.format(new Date(status.lastReceivedAt)) + '.'
      : 'Waiting for a test message. Send a message to the work number from another test phone, then check here.';
  }

  async function setupAction(data) {
    if (setupPending) return;
    setupPending = true;
    setupError.hidden = true;
    for (const control of setup.querySelectorAll('button,input')) control.disabled = true;
    try {
      if (data) await write('whatsapp/connection', { method: 'POST', data });
      else renderSetup((await api('workspace')).whatsappStatus);
      if (data?.action === 'connect') connect.reset();
    } catch (error) {
      setupError.textContent = error.message;
      setupError.hidden = false;
    } finally {
      for (const control of setup.querySelectorAll('button,input')) control.disabled = false;
      setupPending = false;
    }
  }
  byId('whatsapp-setup').addEventListener('click', () => {
    setupError.hidden = true;
    renderSetup(getWorkspace()?.whatsappStatus);
    setup.showModal();
  });
  byId('whatsapp-setup-close').addEventListener('click', () => { if (!setupPending) setup.close(); });
  setup.addEventListener('cancel', event => { if (setupPending) event.preventDefault(); });
  connect.addEventListener('submit', event => {
    event.preventDefault();
    setupAction({ action: 'connect', dedicatedWorkNumber: connect.elements.dedicatedWorkNumber.checked, noticeAccepted: connect.elements.noticeAccepted.checked });
  });
  check.addEventListener('click', () => setupAction());
  disconnect.addEventListener('click', () => setupAction({ action: 'disconnect' }));
  coverage.addEventListener('click', () => setupAction({ action: 'coverage', enabled: !getWorkspace()?.whatsappStatus.autoReply }));

  function render(state) {
    renderSetup(state.whatsappStatus);
    const events = [...(state.calendar ?? [])].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const today = events.filter(row => row.date === state.overview?.today && row.status === 'Scheduled');
    const calendarRow = row => {
      const listing = state.listings.find(item => item.id === row.listingId);
      const conversation = state.conversations.find(item => item.id === row.conversationId);
      // The heading says these are today's and scheduled, so add only what the title does not already say.
      const detail = [row.time, ...[row.kind, listing?.title, conversation?.contact]
        .filter(text => text && !row.title.toLowerCase().includes(text.toLowerCase()))].join(' · ');
      return itemButton(row.title, detail, () => openAppointment(row));
    };
    calendar.update(state);
    byId('today-agenda').replaceChildren(...today.map(calendarRow));
    byId('today-agenda-empty').hidden = today.length > 0;

    if (!document.querySelector('[data-view="activity"]').hidden) {
      if (requestId) loadCatchup();
      else showActivity();
    }
  }

  return {
    openAppointment,
    showAppointment(row) {
      calendar.goTo(row.date);
      openAppointment(row);
    },
    render,
    navigate(page) {
      if (page === 'agenda') calendar.render();
      if (page === 'activity' && getWorkspace()) showActivity();
    }
  };
}
