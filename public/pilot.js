const byId = id => document.getElementById(id);
const types = {
  draft_prepared: 'Draft prepared', reply_sent: 'Accepted by WhatsApp', reply_delivered: 'Delivered',
  reply_failed: 'Delivery failed', reply_unconfirmed: 'Send unconfirmed', handoff: 'Handed to agent',
  takeover: 'Agent took over', resolved: 'Marked handled', task_completed: 'Task completed', deal_won: 'Deal won', viewing_completed: 'Viewing completed'
};

export function activityLabel(event) {
  return types[event.type] ?? 'Workspace activity';
}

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

export function setupPilotFeatures({ api, write, getWorkspace, openSource }) {
  const editor = byId('agenda-editor');
  const form = byId('agenda-form');
  const save = form.querySelector('[type=submit]');
  const appointmentDownload = byId('agenda-download');
  const appointmentError = byId('agenda-error');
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
    form.elements.listingId.replaceChildren(new Option('No listing', ''), ...listings.map(item => new Option(item.title, item.id)));
    form.elements.conversationId.replaceChildren(new Option('No conversation', ''), ...conversations.map(item => new Option(item.contact, item.id)));
    const values = { date: state.overview?.today ?? '', time: '09:00', duration: 30, kind: 'Viewing', status: 'Scheduled', ...row };
    for (const name of ['title', 'date', 'time', 'duration', 'kind', 'status', 'listingId', 'conversationId']) {
      form.elements[name].value = values[name] ?? '';
    }
    byId('agenda-editor-title').textContent = row.id ? 'Edit appointment' : 'New appointment';
    appointmentDownload.hidden = !row.id;
    appointmentError.hidden = true;
    editor.showModal();
    form.elements.title.focus();
  }

  byId('agenda-add').addEventListener('click', () => openAppointment());
  function dismissAppointment() {
    editor.close();
    if (location.hash.startsWith('#agenda/')) window.history.replaceState(null, '', '#agenda');
  }
  byId('agenda-close').addEventListener('click', () => { if (!pending) dismissAppointment(); });
  editor.addEventListener('cancel', event => { event.preventDefault(); if (!pending) dismissAppointment(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    const data = Object.fromEntries(new FormData(form));
    data.duration = Number(data.duration);
    for (const key of ['leadId', 'threadId', 'dealId', 'contactId']) if (editing[key]) data[key] = editing[key];
    const body = JSON.stringify(data);
    if (attempt?.body !== body) attempt = { body, key: crypto.randomUUID() };
    const done = SylonUI.beginButton(save);
    if (!done) return;
    pending = true;
    for (const control of form.elements) if (control !== save) control.disabled = true;
    appointmentError.hidden = true;
    try {
      await write(editing.id ? 'calendar/' + editing.id : 'calendar', {
        method: editing.id ? 'PUT' : 'POST', version: editing.version, ...attempt
      });
      await done('Appointment saved.');
      dismissAppointment();
      byId('notification').textContent = 'Appointment saved.';
    } catch (error) {
      appointmentError.textContent = error.message;
      appointmentError.hidden = false;
    } finally {
      for (const control of form.elements) control.disabled = false;
      done();
      pending = false;
    }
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

  async function loadCatchup() {
    const region = byId('catchup-open');
    try {
      const data = await api('catch-up');
      if (document.querySelector('[data-view="activity"]').hidden) return;
      region.replaceChildren(
        ...data.inbox.map(row => itemButton(row.name, row.label, () => { location.hash = '#inbox/' + row.id; })),
        ...data.tasks.map(row => itemButton(row.title, 'Follow-up due ' + row.due, () => { location.hash = '#tasks/' + row.id; })),
        ...data.leads.map(row => itemButton(row.name || 'Enquiry', row.routingReason, () => { location.hash = '#leads/' + row.id; }))
      );
    } catch (error) { byId('catchup-status').textContent = error.message; }
  }

  async function history(page = 1, query = applied) {
    const id = ++requestId;
    summary.textContent = 'Loading activity…';
    exportButton.disabled = previous.disabled = next.disabled = true;
    try {
      const result = await api('activity?' + new URLSearchParams([...query, ['page', page]]));
      if (id !== requestId) return;
      applied = query;
      activePage = page;
      const state = getWorkspace();
      byId('history-records').replaceChildren(...result.items.map(event => {
        const available = event.source === 'whatsapp' ? state.whatsappThreads.some(row => row.id === event.recordId && !row.excluded)
          : ['tasks', 'deals', 'calendar'].includes(event.source) || state.conversations.some(row => row.id === event.recordId);
        return itemButton(activityLabel(event) + (event.contact ? ' · ' + event.contact : ''),
          dateTime.format(new Date(event.createdAt)) + (event.actor ? ' · ' + (event.actor === 'agent' ? 'Agent' : 'Sylon') : ''),
          available ? () => openSource(event) : undefined);
      }));
      summary.textContent = result.total ? result.total + (result.total === 1 ? ' event' : ' events') + ' · Page ' + page
        : 'No activity matched this period and filter.';
      previous.disabled = page === 1;
      next.disabled = page * result.pageSize >= result.total;
      exportButton.disabled = false;
    } catch (error) {
      if (id !== requestId) return;
      byId('history-records').replaceChildren();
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
    exportButton.disabled = true;
    try {
      localDownload(await api('activity.csv?' + applied, { download: true }), 'sylon-activity.csv');
      byId('notification').textContent = 'Activity CSV downloaded.';
    } catch (error) {
      summary.textContent = error.message;
    } finally {
      exportButton.disabled = false;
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
    byId('whatsapp-setup-state').textContent = !status?.configured ? 'Ask the pilot operator to configure your work number.'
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
    if (requestId === 0 && !document.querySelector('[data-view="activity"]').hidden) history();
    const events = [...(state.calendar ?? [])].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const today = events.filter(row => row.date === state.overview?.today && row.status === 'Scheduled');
    const calendarRow = row => {
      const listing = state.listings.find(item => item.id === row.listingId);
      const conversation = state.conversations.find(item => item.id === row.conversationId);
      const detail = [dayFormat.format(new Date(row.date + 'T12:00:00Z')) + ' · ' + row.time,
        row.kind, row.status, listing?.title, conversation?.contact].filter(Boolean).join(' · ');
      return itemButton(row.title, detail, () => openAppointment(row));
    };
    byId('agenda-records').replaceChildren(...events.map(calendarRow));
    byId('agenda-empty').hidden = events.length > 0;
    byId('today-agenda').replaceChildren(...today.map(calendarRow));
    byId('today-agenda-empty').hidden = today.length > 0;

    const open = state.whatsappThreads.filter(row => !row.excluded && row.handoff?.status !== 'resolved' &&
      (row.draft || row.handoff || row.messages.at(-1)?.direction === 'incoming'));
    if (!document.querySelector('[data-view="activity"]').hidden) loadCatchup();
    byId('catchup-status').textContent = !state.whatsappStatus?.connected ? 'WhatsApp inbox is disconnected.'
      : (open.length ? open.length + ' open chats. ' : 'No open chats. ') + (state.whatsappStatus.lastReceivedAt
        ? 'Last message ' + dateTime.format(new Date(state.whatsappStatus.lastReceivedAt)) + '.' : '');
  }

  return { openAppointment, render, navigate: page => { if (page === 'activity' && getWorkspace()) { history(activePage); loadCatchup(); } } };
}
