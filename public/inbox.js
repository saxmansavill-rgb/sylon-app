import { sourceWorkLinks } from './work-ui.js';
import { button, choices, node, relatedLink } from './crm.js';
import { contactChoices, contactPicker } from './contact-picker.js';

const byId = id => document.getElementById(id);
const clock = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const delivery = { pending: 'Waiting for WhatsApp', accepted: 'Accepted by WhatsApp', delivered: 'Delivered',
  failed: 'Delivery failed', cancelled: 'Send cancelled', unknown: 'Delivery unconfirmed' };

function time(value) {
  return value && !Number.isNaN(Date.parse(value)) ? clock.format(new Date(value)) : '';
}

function field(label, control) {
  const result = node('label', label, 'field');
  result.append(control);
  return result;
}

function picker(items, selected) {
  const control = node('select');
  choices(control, items, selected);
  return control;
}

function submitButton(label) {
  const control = node('button', label, 'sylon-btn button primary');
  control.type = 'submit';
  return control;
}

function sendButton(label) {
  const control = submitButton(label);
  const icon = document.createElement('span');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const glyph = document.createElementNS(ns, 'use');
  icon.className = 'sylon-btn__icon';
  icon.setAttribute('aria-hidden', 'true');
  glyph.setAttribute('href', '#icon-send');
  svg.append(glyph);
  icon.append(svg);
  control.prepend(icon);
  control.dataset.sylonIcon = 'send';
  return control;
}
export function setupInbox({ api, filters, getWorkspace, onChanged, openWhatsApp, startWork, openAppointment, live }) {
  const scope = byId('inbox-scope');
  const agent = byId('inbox-agent');
  const channel = byId('inbox-channel');
  const folder = byId('inbox-folders');
  const layout = byId('inbox-layout');
  const summary = byId('inbox-summary');
  const queue = byId('inbox-list');
  const panel = byId('inbox-thread');
  const search = byId('inbox-search');
  let searchTimer;
  let active = false;
  let id;
  let connected;
  let logged;
  // The inbox shows WhatsApp chats and logged conversations a page (100) at a time; "Show more" asks for more.
  const pageSize = 100;
  let whatsappLimit = pageSize;
  let loggedLimit = pageSize;
  const more = button('Show more', () => {
    if (connected?.total > connected.items.length) whatsappLimit = Math.min(whatsappLimit + pageSize, pageSize * 10);
    if (logged?.total > logged.rows.length) loggedLimit = Math.min(loggedLimit + pageSize, pageSize * 10);
    more.disabled = true;
    loadQueue();
  });
  more.hidden = true;
  queue.after(more);
  let listRequest = 0;
  let detailRequest = 0;
  let fingerprint;
  let pending = false;
  let sendAttempt;
  let noteAttempt;
  let session;
  // What this member may do (F6); each chat also says whether they may change it.
  const may = action => SylonUI.can(session, action);

  const showsWhatsApp = () => ['all', 'connected'].includes(channel.value);
  // Logged conversations belong to no one, so a view narrowed to one agent shows only their WhatsApp chats (F7).
  const showsLogged = () => channel.value !== 'connected' && !agent.value;
  let restored = false;
  async function restore() {
    if (restored || !filters) return;
    await filters.load();
    restored = true;
    const saved = filters.get('inbox');
    if (saved.scope) scope.value = saved.scope;
    if (saved.folder) folder.value = saved.folder;
    if (saved.channel) channel.value = saved.channel;
    filters.fill(agent, saved.agent);
  }
  const loggedChannel = () => ['all', 'logged'].includes(channel.value) ? '' : channel.value;
  // Someone working alone has no member list: whatever they did is their own.
  const memberName = (thread, memberId) => thread.members.find(row => row.id === memberId)?.name ?? (thread.members.length ? 'Former teammate' : 'You');

  function queueRow({ page, id: recordId, name, meta, preview, status }) {
    const row = node('li');
    const link = relatedLink('', page, recordId);
    link.className = 'record';
    link.dataset.id = recordId;
    if (page === 'inbox' && id === recordId) link.setAttribute('aria-current', 'true');
    const main = node('span', '', 'record-main');
    main.append(node('strong', name, 'record-title'), node('span', meta, 'record-detail'));
    if (preview) main.append(node('span', preview, 'record-note'));
    link.append(main);
    if (status) link.append(node('span', status, 'record-status'));
    row.append(link);
    return row;
  }

  function renderQueue(quiet = false) {
    const state = getWorkspace();
    const source = channel.value;
    const manual = showsLogged() ? (logged?.rows ?? []).filter(row => source === 'all' || source === 'logged' || row.channel === source) : [];
    const whatsapp = showsWhatsApp() ? connected?.items ?? [] : [];
    const rows = [
      ...manual.map(row => ({
        page: 'inbox/logged', id: row.id, name: row.contact, meta: row.channel + ' · Logged', preview: row.nextAction || row.notes,
        at: row.updatedAt ?? '', priority: row.followUpPriority === 'overdue' ? 2 : row.followUpPriority === 'today' ? 1 : 0,
        status: row.followUpPriority === 'overdue' ? 'Overdue' : row.followUpPriority === 'today' ? 'Follow up today' : ''
      })),
      ...whatsapp.map(thread => ({
        page: 'inbox', id: thread.id, name: thread.name, at: thread.latestAt, preview: thread.match?.text ?? thread.preview,
        meta: ['WhatsApp', thread.ownerId ? memberName(connected, thread.ownerId) : '', time(thread.latestAt)].filter(Boolean).join(' · '),
        priority: thread.needsAttention ? 3 : thread.unread ? 2 : 0,
        status: [thread.needsAttention ? 'Needs you' : '', thread.unread ? thread.unread + ' unread' : ''].filter(Boolean).join(' · ')
      }))
    ].sort((a, b) => b.priority - a.priority || b.at.localeCompare(a.at) || a.name.localeCompare(b.name));

    const total = (showsWhatsApp() ? connected?.total ?? whatsapp.length : 0) + (showsLogged() ? logged?.total ?? manual.length : 0);
    more.hidden = total <= rows.length || (whatsappLimit >= pageSize * 10 && loggedLimit >= pageSize * 10);
    more.disabled = false;
    summary.textContent = rows.length ? total + (total === 1 ? ' conversation' : ' conversations') +
      (total > rows.length ? ' · showing ' + rows.length : '') :
      search.value.trim() ? 'No conversations match this search.'
        : showsWhatsApp() && !state?.whatsappStatus?.connected
          ? 'WhatsApp is disconnected. Log a conversation to start here.'
          : 'No conversations match this view.';
    if (!quiet || !queue.contains(document.activeElement)) queue.replaceChildren(...rows.map(queueRow));
  }

  async function loadQueue(quiet = false) {
    const request = ++listRequest;
    if (!quiet && !queue.children.length) summary.textContent = 'Loading inbox…';
    try {
      await restore();
      const [whatsapp, conversations] = await Promise.all([
        showsWhatsApp() ? api('inbox?' + new URLSearchParams({ scope: scope.value, folder: folder.value, q: search.value.trim(), limit: whatsappLimit,
          ...(agent.value ? { agent: agent.value } : {}) })) : undefined,
        showsLogged() ? api('conversations?' + new URLSearchParams({ channel: loggedChannel(), q: search.value.trim(), limit: loggedLimit })) : undefined
      ]);
      if (!active || request !== listRequest) return;
      connected = whatsapp;
      logged = conversations;
      renderQueue(quiet);
      return true;
    } catch (error) {
      if (!quiet && request === listRequest && active) {
        renderQueue();
        summary.textContent = 'Could not load the inbox. ' + error.message;
      }
    }
  }

  function errorMessage(message) {
    const target = byId('inbox-action-error');
    if (target) {
      target.textContent = message;
      target.hidden = !message;
    } else summary.textContent = message;
  }

  async function mutate(thread, data, trigger) {
    if (pending || id !== thread.id) return;
    const done = trigger && SylonUI.beginButton(trigger);
    pending = true;
    const controls = [...panel.querySelectorAll('button, input, select, textarea')].filter(control => !control.disabled && control !== trigger);
    for (const control of controls) control.disabled = true;
    errorMessage('');
    try {
      await api('inbox/' + thread.id, { method: 'POST', data });
      await done?.(data.action === 'reply' ? 'Reply submitted.' : 'Conversation updated.');
      if (data.action === 'reply') sendAttempt = undefined;
      if (data.action === 'mention') noteAttempt = undefined;
      await onChanged();
      if (id === thread.id) {
        await loadDetail();
        await loadQueue(true);
      }
    } catch (error) {
      if (id === thread.id) errorMessage(error.message);
    } finally {
      done?.();
      pending = false;
      for (const control of controls) control.disabled = false;
    }
  }

  function transcript(thread) {
    const region = node('div', '', 'inbox-transcript');
    if (thread.firstMessage > 0) {
      const earlier = button('Show earlier messages', async () => {
        earlier.disabled = true;
        try {
          const older = await api('inbox/' + thread.id + '?' + new URLSearchParams({ before: thread.firstMessage }));
          if (!region.isConnected) return;
          region.replaceWith(transcript({ ...thread, messages: [...older.messages, ...thread.messages], firstMessage: older.firstMessage }));
        } catch (error) {
          errorMessage(error.message);
          earlier.disabled = false;
        }
      });
      region.append(node('p', thread.firstMessage + (thread.firstMessage === 1 ? ' earlier message' : ' earlier messages'), 'form-note'), earlier);
    }
    const list = node('ol', '', 'whatsapp-messages');
    list.setAttribute('aria-label', 'Messages');
    for (const message of thread.messages) {
      const row = node('li', '', 'whatsapp-message');
      const author = message.direction === 'incoming' ? thread.name : message.direction === 'sylon' ? 'Sylon' :
        message.agentId ? memberName(thread, message.agentId) : 'Agent';
      row.append(node('strong', author + (message.at ? ' · ' + time(message.at) : '')), node('p', message.text));
      if (delivery[message.delivery]) row.append(node('small', delivery[message.delivery], 'form-note'));
      list.append(row);
    }
    if (!thread.messages.length) region.append(node('p', 'No messages have arrived yet.', 'form-note'));
    region.append(list);
    return region;
  }

  function ownershipForm(thread) {
    const form = node('form', '', 'crm-form');
    const teams = [['', 'Agency inbox'], ...thread.teams.map(team => [team.id, team.name])];
    if (thread.teamId && !teams.some(([key]) => key === thread.teamId)) teams.push([thread.teamId, 'Former team']);
    const team = picker(teams, thread.teamId);
    const owner = node('select');
    const updateMembers = () => {
      const group = thread.teams.find(row => row.id === team.value);
      const members = group ? thread.members.filter(row => group.memberIds.includes(row.id)) : thread.members;
      choices(owner, [['', 'Unassigned'], ...members.map(row => [row.id, row.name])], thread.ownerId);
    };
    updateMembers();
    team.addEventListener('change', updateMembers);
    if (thread.canManage) form.append(field('Inbox', team));
    form.append(field('Assigned agent', owner), submitButton('Save assignment'));
    form.addEventListener('submit', event => {
      event.preventDefault();
      mutate(thread, { action: 'assign', ownerId: owner.value, teamId: team.value });
    });
    return form;
  }

  function linkForm(thread) {
    const form = node('form', '', 'crm-form');
    const current = thread.contact?.id ?? '';
    const contact = picker(contactChoices([['', 'Choose a contact']], current, { [current]: thread.contact?.name }), current);
    const lead = picker([['', 'No enquiry selected']], '');
    contact.required = true;
    const refreshLeads = async () => {
      const chosen = contact.value;
      choices(lead, [['', 'No enquiry selected']], '');
      if (!chosen) return;
      lead.disabled = true;
      try {
        const person = await api('people/' + chosen);
        if (contact.value === chosen) {
          choices(lead, [['', 'No enquiry selected'], ...person.leads.map(row => [row.id, row.source + ' · ' + time(row.occurredAt)])], thread.lead?.id ?? '');
        }
      } catch (error) { if (contact.isConnected) errorMessage(error.message); }
      finally { if (contact.value === chosen) lead.disabled = false; }
    };
    contact.addEventListener('change', refreshLeads);
    form.append(field('Contact', contact), field('Enquiry', lead), submitButton('Save links'));
    contactPicker(contact, api);
    form.addEventListener('submit', event => {
      event.preventDefault();
      mutate(thread, { action: 'link', contactId: contact.value, leadId: lead.value });
    });
    return { form, refreshLeads };
  }

  function replyForm(thread) {
    const region = node('div', '', 'inbox-reply');
    if (thread.queued) region.append(node('p', 'Sylon has a reply queued.', 'form-note'));
    if (thread.draft) {
      const draft = node('div', '', 'whatsapp-message');
      draft.append(node('strong', 'Sylon draft'), node('p', thread.draft));
      region.append(draft);
    }
    if (!thread.canReply) {
      if (!thread.closedAt) region.append(node('p', thread.replyStatus || 'Take this conversation to reply.', 'form-note'));
      return region;
    }
    const form = node('form', '', 'crm-form');
    const input = node('textarea');
    input.rows = 3;
    input.maxLength = 4096;
    input.required = true;
    input.dataset.inboxDraft = 'reply';
    form.append(field('Reply on WhatsApp', input));
    const actions = node('div', '', 'crm-actions');
    if (thread.draft) actions.append(button('Use Sylon draft', () => { input.value = thread.draft; input.focus(); }));
    actions.append(button('Use template', async () => {
      try {
        const { rows } = await api('templates');
        const templates = picker([['', 'Choose a reply template'], ...rows.map(row => [row.id, row.name])], '');
        const line = node('div', '', 'crm-actions');
        line.append(field('Template', templates), button('Preview and insert', async () => {
          if (!templates.value) return;
          try {
            const draft = await api('templates/preview', { method: 'POST', data: { threadId: thread.id, templateId: templates.value } });
            if (draft.missing.length) errorMessage('Missing template values: ' + draft.missing.join(', '));
            else { input.value = draft.text; input.focus(); line.remove(); }
          } catch (error) { errorMessage(error.message); }
        }));
        if (!form.querySelector('[name=replyTemplate]')) {
          templates.name = 'replyTemplate';
          form.insertBefore(line, actions);
        }
      } catch (error) { errorMessage(error.message); }
    }));
    actions.append(sendButton('Send reply'));
    form.append(actions);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      if (sendAttempt?.text !== text) sendAttempt = { text, id: crypto.randomUUID() };
      mutate(thread, { action: 'reply', text, requestId: sendAttempt.id }, event.submitter ?? form.querySelector('[type=submit]'));
    });
    region.append(form);
    return region;
  }

  function privateNotes(thread) {
    const region = node('details');
    region.append(node('summary', 'Private teammate notes' + (thread.notes.length ? ' (' + thread.notes.length + ')' : '')));
    for (const note of thread.notes) {
      const from = note.from === session?.account.id ? 'You' : memberName(thread, note.from);
      const to = note.to === session?.account.id ? 'you' : memberName(thread, note.to);
      const row = node('div', '', 'whatsapp-message');
      row.append(node('strong', from + ' → ' + to + ' · ' + time(note.at)), node('p', note.text));
      region.append(row);
    }
    if (!thread.mentionedMembers.length) {
      region.append(node('p', 'Notes can be sent to teammates who have access to this conversation.', 'form-note'));
      return region;
    }
    const form = node('form', '', 'crm-form');
    const to = picker([['', 'Choose a teammate'], ...thread.mentionedMembers.map(row => [row.id, row.name])], '');
    to.required = true;
    const input = node('textarea');
    input.maxLength = 800;
    input.rows = 2;
    input.required = true;
    input.dataset.inboxDraft = 'note';
    form.append(field('To', to), field('Private note', input), submitButton('Save note'));
    form.addEventListener('submit', event => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      const signature = JSON.stringify([to.value, text]);
      if (noteAttempt?.signature !== signature) noteAttempt = { signature, id: crypto.randomUUID() };
      mutate(thread, { action: 'mention', to: to.value, text, requestId: noteAttempt.id });
    });
    region.append(form);
    return region;
  }

  function timeline(thread) {
    const region = node('details');
    region.append(node('summary', 'Assignment history'));
    const list = node('ol', '', 'lead-timeline');
    const events = {
      taken: row => row.ownerId ? 'Took the conversation' : 'Started handling the conversation',
      assigned: row => row.ownerId ? 'Assigned to ' + memberName(thread, row.ownerId) : 'Moved to the shared queue',
      closed: () => 'Marked handled', reopened: () => 'Reopened', linked: () => 'Updated contact and enquiry links',
      'incoming-reopened': () => 'Reopened by a new incoming message'
    };
    for (const row of [...thread.timeline].reverse()) {
      const label = events[row.type]?.(row);
      if (label) list.append(node('li', [time(row.at), row.actorId ? memberName(thread, row.actorId) : '', label].filter(Boolean).join(' · ')));
    }
    region.append(list.children.length ? list : node('p', 'No assignment changes yet.', 'form-note'));
    return region;
  }

  function renderThread(thread) {
    const head = node('header', '', 'inbox-thread-head');
    const title = node('h2', thread.name);
    title.tabIndex = -1;
    const back = node('a', 'Back to inbox', 'sylon-btn button secondary inbox-back');
    back.href = '#inbox';
    const owner = thread.ownerId ? memberName(thread, thread.ownerId) : 'Unassigned';
    head.append(back, title, node('p', ['WhatsApp', owner, thread.closedAt ? 'Handled' : 'Open'].join(' · '), 'form-note'));
    const links = node('div', '', 'crm-actions inbox-links');
    if (thread.contact) links.append(relatedLink('Open contact', 'people', thread.contact.id));
    if (thread.lead) links.append(relatedLink('Open enquiry', 'leads', thread.lead.id));
    links.append(...sourceWorkLinks(thread));
    const refs = { threadId: thread.id, contactId: thread.contact?.id ?? '', leadId: thread.lead?.id ?? '', listingId: thread.listingId };
    if (may('task.edit')) links.append(button('Add follow-up', () => startWork('tasks', refs)));
    if (may('appointment.edit')) links.append(button('Book viewing', () => openAppointment({ ...refs, title: ('Viewing · ' + thread.name).slice(0, 120) })));
    if (may('deal.edit') && (thread.contact || thread.listingId)) links.append(button('New deal', () => startWork('deals', refs)));
    if (may('thread.edit')) links.append(button('WhatsApp controls', async () => { await onChanged(); openWhatsApp(thread.id); }));
    const tools = node('details', '', 'workspace-disclosure');
    tools.append(node('summary', 'Conversation tools'), links);
    const actions = node('div', '', 'crm-actions');
    if (thread.canTake) actions.append(button('Take conversation', () => mutate(thread, { action: 'take' })));
    if (thread.canEdit) actions.append(button(thread.closedAt ? 'Reopen' : 'Mark handled',
      () => mutate(thread, { action: thread.closedAt ? 'reopen' : 'close' })));
    const error = node('p', '', 'notice');
    error.id = 'inbox-action-error';
    error.hidden = true;
    error.setAttribute('role', 'alert');
    const elements = [head, error, transcript(thread), actions, replyForm(thread), tools];
    let linkControls;
    if (thread.canEdit && !thread.closedAt) {
      if (thread.agency) {
        const assign = node('details');
        assign.append(node('summary', 'Assign or hand over'), ownershipForm(thread));
        elements.push(assign);
      }
      const link = node('details');
      linkControls = linkForm(thread);
      link.append(node('summary', 'Link contact and enquiry'), linkControls.form);
      link.addEventListener('toggle', () => { if (link.open) linkControls.refreshLeads(); });
      elements.push(link);
    }
    if (thread.agency) elements.push(privateNotes(thread));
    elements.push(timeline(thread));
    panel.replaceChildren(...elements);
    return title;
  }

  async function loadDetail(quiet = false, focus = false) {
    const requested = id;
    const request = ++detailRequest;
    if (!requested || !active) return;
    try {
      const thread = await api('inbox/' + requested);
      if (request !== detailRequest || requested !== id || !active) return;
      const signature = JSON.stringify(thread);
      const editing = panel.contains(document.activeElement) && document.activeElement.matches('button, input, select, textarea, summary');
      const rendered = !quiet || (signature !== fingerprint && !hasDraft() && !editing);
      if (rendered) {
        fingerprint = signature;
        const title = renderThread(thread);
        if (focus) title.focus({ preventScroll: true });
      }
      if (rendered && thread.unread && thread.latestIncomingId) {
        await api('inbox/' + requested, { method: 'POST', data: { action: 'read', incomingId: thread.latestIncomingId } });
        if (active && id === requested) await loadQueue(true);
      }
    } catch (error) {
      if (request !== detailRequest || requested !== id) return;
      if (error.status === 404) {
        panel.replaceChildren(node('p', 'This conversation is no longer available in your inbox.', 'empty'));
        await loadQueue(true);
      } else errorMessage(error.message);
    }
  }

  function changeFilter() {
    filters?.save('inbox', { scope: scope.value, folder: folder.value, channel: channel.value, agent: agent.value });
    connected = logged = undefined;
    whatsappLimit = loggedLimit = pageSize;
    if (active) renderQueue();
    loadQueue();
  }
  scope.addEventListener('change', changeFilter);
  channel.addEventListener('change', changeFilter);
  folder.addEventListener('change', changeFilter);
  agent.addEventListener('change', changeFilter);
  // Searching keeps the current list on screen until the results arrive.
  function searchQueue() {
    clearTimeout(searchTimer);
    whatsappLimit = loggedLimit = pageSize;
    loadQueue();
  }
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(searchQueue, 250);
  });
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); searchQueue(); }
  });
  byId('inbox-refresh').addEventListener('click', async event => {
    const done = SylonUI.beginButton(event.currentTarget);
    if (!done) return;
    const [loaded] = await Promise.all([loadQueue(), onChanged(), hasDraft() ? undefined : loadDetail()]);
    done(loaded ? 'Inbox refreshed.' : undefined);
  });
  function hasDraft() {
    return Array.from(panel.querySelectorAll('[data-inbox-draft]')).some(control => control.value);
  }

  return {
    missingLoggedConversation() {
      summary.textContent = 'This logged conversation is no longer available.';
    },
    workspaceChanged() {
      if (active) loadQueue(true);
    },
    setSession(value) {
      session = value;
      scope.closest('label').hidden = value?.workspace?.kind !== 'agency';
      setInterval(() => {
        if (!active || document.hidden || pending || !(live?.pollDue('inbox') ?? true)) return;
        loadQueue(true);
        if (id) loadDetail(true);
      }, 8000);
      live?.onChange(topics => {
        if (!topics.has('inbox') || !active || document.hidden || pending) return;
        loadQueue(true);
        if (id) loadDetail(true);
      });
    },
    navigate(page, threadId) {
      active = page === 'inbox';
      if (!active) return;
      if (id !== threadId) {
        id = threadId;
        fingerprint = sendAttempt = noteAttempt = undefined;
        panel.replaceChildren(node('p', id ? 'Loading conversation…' : 'Choose a conversation to see its messages and next action.', 'empty'));
      }
      layout.toggleAttribute('data-thread-open', Boolean(id));
      loadQueue();
      if (id) loadDetail(false, true);
    }
  };
}
