import { HttpError } from './listing-details.mjs';
import { actorFor, agentFilter, can, holdersOf, scopeOf, sessionActor, writes } from './permissions.mjs';
import { canSeeLead } from './lead-routing.mjs';
import { recordActivity } from './history.mjs';
import { byField, byId } from './record-index.mjs';
import { pageOf, pageSizes } from './paging.mjs';
import { searcher, searchFields, searchWords } from './search.mjs';

export const inboxFolders = ['open', 'new', 'assigned', 'drafts', 'sent', 'closed'];
const successful = ['accepted', 'delivered', 'sent'];

function teamIncludes(roster, teamId, id) {
  return !teamId || Boolean(roster.teams.find(row => row.id === teamId)?.memberIds.includes(id));
}

function assignment(thread, roster) {
  const stored = thread.inbox ?? {};
  const teamId = stored.teamId ?? '';
  const ownerId = roster.members.some(row => row.id === stored.ownerId) && teamIncludes(roster, teamId, stored.ownerId) ? stored.ownerId : '';
  return { teamId, ownerId };
}

export const inboxActor = sessionActor;

// Who may see a chat: its agent, its team when no agent has it, anyone when neither; managers and read-only members by scope.
export function canReadThread(thread, actor) {
  return !thread.excluded && can(actor, 'thread.view', holdersOf.thread(assignment(thread, actor), actor));
}
// Changing a chat needs it in hand: an agent takes it first, a team leader or manager acts on it within reach.
const handHolders = thread => ({ ownerId, teamId }) => ({ members: [ownerId].filter(Boolean), teamId });
const inHand = (thread, actor, action = 'thread.edit') => can(actor, action, handHolders(thread)(assignment(thread, actor)));
// A teammate, seen with their own role, to check what they could read.
const asMember = (actor, member) => actorFor({ id: member.id, role: member.role, agency: actor.agency, members: actor.members, teams: actor.teams, branches: actor.branches });

export function scopedMessages(workspace, actor, { includeExcluded = false } = {}) {
  const visible = workspace.whatsappThreads.filter(thread => canReadThread(thread, actor));
  const allowed = new Set(visible.map(row => row.id));
  const excluded = new Set(workspace.whatsappThreads.filter(row => row.excluded).map(row => row.id));
  const rows = includeExcluded && can(actor, 'thread.team')
    ? [...visible, ...workspace.whatsappThreads.filter(row => row.excluded)]
    : visible;
  // Frozen like saved collections, so lookups over them are indexed once per request (record-index.mjs).
  return {
    ...workspace,
    whatsappThreads: Object.freeze(rows.map(({ inbox, ...thread }) => thread)),
    activity: Object.freeze((workspace.activity ?? []).filter(row => row.source !== 'whatsapp' || allowed.has(row.recordId) || (scopeOf(actor, 'thread.view') === 'agency' && !excluded.has(row.recordId))))
  };
}

function inboxState(thread) {
  return thread.inbox ??= { history: [], notes: [], readBy: {} };
}

function addEvent(state, type, actor, extra = {}) {
  state.history.push({ type, actorId: actor.id, at: new Date().toISOString(), ...extra });
}

function pauseForAgent(thread) {
  delete thread.pendingReply;
  thread.handoff = { ...thread.handoff, status: 'owned', manual: thread.handoff?.manual ?? !thread.handoff };
}

function close(thread, state, actor) {
  state.closedAt = new Date().toISOString();
  thread.paused = true;
  delete thread.pendingReply;
  thread.draft = null;
  thread.handoff = { ...thread.handoff, status: 'resolved', manual: thread.handoff?.manual ?? !thread.handoff };
  addEvent(state, 'closed', actor);
}

export function onInboxInbound(thread, message) {
  const state = thread.inbox;
  if (!state?.closedAt || (message.at && Math.floor(Date.parse(message.at) / 1000) < Math.floor(Date.parse(state.closedAt) / 1000))) return;
  delete state.closedAt;
  if (state.ownerId) pauseForAgent(thread);
  else {
    thread.paused = false;
    thread.handoff = { status: 'waiting', title: 'New reply in a closed conversation', reason: 'The sender replied after this conversation was closed.', messageId: message.id, openedAt: new Date().toISOString() };
  }
  addEvent(state, 'incoming-reopened', { id: '' });
}

function linked(workspace, thread, actor) {
  const chosen = thread.inbox?.leadId;
  const candidates = chosen ? [byId(workspace.leads).get(chosen)].filter(Boolean) : byField(workspace.leads, 'whatsappThreadId').get(thread.id) ?? [];
  const lead = candidates.find(row => canSeeLead(row, actor));
  const contactId = thread.inbox?.contactId || lead?.contactId;
  const found = byId(workspace.contacts).get(contactId);
  const person = found && !found.archivedAt ? found : undefined;
  return { contact: person ? { id: person.id, name: person.name } : null, lead: lead ? { id: lead.id, name: lead.name } : null };
}

export function contactInboxThreads(workspace, id, actor) {
  return workspace.whatsappThreads.filter(row => canReadThread(row, actor) && linked(workspace, row, actor).contact?.id === id)
    .map(row => ({ id: row.id, name: row.contact, channel: 'WhatsApp' }));
}

export function leadInboxThread(workspace, lead, actor) {
  return workspace.whatsappThreads.find(row => canReadThread(row, actor) &&
    (row.inbox?.leadId === lead.id || (!row.inbox?.leadId && lead.whatsappThreadId === row.id)))?.id ?? null;
}

export function rekeyInboxContact(workspace, primaryId, duplicateId) {
  for (const thread of workspace.whatsappThreads) {
    if (thread.inbox?.contactId === duplicateId) thread.inbox.contactId = primaryId;
  }
}

function messageView(message) {
  const delivery = { attempted: 'pending', sent: 'accepted', accepted: 'accepted', delivered: 'delivered', failed: 'failed',
    cancelled: 'cancelled', uncertain: 'unknown' };
  return {
    id: message.requestId ?? message.id, channel: 'WhatsApp', direction: message.direction, text: message.text,
    providerId: message.direction === 'incoming' || successful.includes(message.delivery) || message.delivery === 'failed' ? message.id : null,
    delivery: message.direction === 'incoming' ? 'inbound' : delivery[message.delivery] ?? 'unknown',
    type: message.type ?? 'text', at: message.at, agentId: message.agentId ?? null
  };
}

function summary(workspace, thread, actor) {
  const state = thread.inbox ?? {};
  const incoming = thread.messages.filter(row => row.direction === 'incoming');
  const seen = incoming.findIndex(row => row.id === state.readBy?.[actor.id]);
  const latest = thread.messages.at(-1);
  return {
    id: thread.id, name: thread.contact, channel: 'WhatsApp', ...assignment(thread, actor),
    ...linked(workspace, thread, actor), closedAt: state.closedAt ?? null,
    unread: incoming.length - seen - 1, latestIncomingId: incoming.at(-1)?.id ?? null,
    latestAt: latest?.at ?? '', preview: latest?.text?.slice(0, 160) ?? '',
    needsAttention: !thread.handoff?.manual && thread.handoff?.status === 'waiting',
    hasDraft: Boolean(thread.draft), queued: Boolean(thread.pendingReply),
    sent: thread.messages.some(row => row.direction !== 'incoming' && successful.includes(row.delivery))
  };
}

// A search (q) keeps chats whose name or number matches, or with a message that does; the latest matching
// message is sent as match.
function searchThreads(threads, q) {
  if (!searchWords(q).length) return { threads, found: new Map() };
  const names = searcher(q, 'threads', searchFields.threads);
  const messages = searcher(q, 'messages', searchFields.messages);
  const found = new Map();
  const kept = threads.filter(thread => {
    const message = thread.messages.findLast(messages);
    if (message) found.set(thread.id, { id: message.id, text: String(message.text ?? '').slice(0, 160), at: message.at ?? '' });
    return Boolean(message) || names(thread);
  });
  return { threads: kept, found };
}

export function inboxList(workspace, actor, query) {
  const folder = query.get('folder') || 'new';
  const scope = query.get('scope') || 'team';
  if (!inboxFolders.includes(folder) || !['mine', 'team'].includes(scope)) throw new HttpError(400, 'Choose an inbox and folder.');
  // `agent` (F7) keeps the chats one member holds.
  const agent = agentFilter(actor, query.get('agent') ?? '');
  const { threads, found } = searchThreads(workspace.whatsappThreads.filter(row => canReadThread(row, actor) && (!agent || assignment(row, actor).ownerId === agent)), query.get('q'));
  const rows = threads
    .map(row => found.has(row.id) ? { ...summary(workspace, row, actor), match: found.get(row.id) } : summary(workspace, row, actor)).filter(row => scope === 'team' || row.ownerId === actor.id || (!actor.agency && !row.ownerId));
  const folders = {
    open: row => !row.closedAt,
    new: row => !row.closedAt && (!row.ownerId || row.unread > 0),
    assigned: row => !row.closedAt && Boolean(row.ownerId),
    drafts: row => !row.closedAt && (row.hasDraft || row.queued),
    sent: row => !row.closedAt && row.sent,
    closed: row => Boolean(row.closedAt)
  };
  const counts = Object.fromEntries(inboxFolders.map(name => [name, rows.filter(folders[name]).length]));
  const items = rows.filter(folders[folder]).sort((a, b) =>
    (folder === 'open' ? Number(b.needsAttention) - Number(a.needsAttention) || Number(b.unread > 0) - Number(a.unread > 0) : 0) ||
    b.latestAt.localeCompare(a.latestAt) || a.id.localeCompare(b.id));
  const { rows: page, ...paging } = pageOf(items, query, pageSizes.chat);
  return { items: page, ...paging, counts, unread: rows.filter(row => !row.closedAt).reduce((sum, row) => sum + row.unread, 0),
    members: actor.members, teams: actor.teams };
}

function transcriptPage(messages, before) {
  const end = Number.isSafeInteger(before) && before >= 0 ? Math.min(before, messages.length) : messages.length;
  const start = Math.max(0, end - pageSizes.chat);
  return { messages: messages.slice(start, end).map(messageView), firstMessage: start, totalMessages: messages.length };
}

function ensureRead(thread, actor) {
  if (!thread || !canReadThread(thread, actor)) throw new HttpError(404, 'Conversation not found.');
}

function requireOwner(thread, actor, action = 'thread.edit') {
  if (!writes(actor)) throw new HttpError(403, 'Read-only members cannot change conversations.');
  if (!inHand(thread, actor, action)) throw new HttpError(409, 'Take this conversation before changing it.');
}

// The transcript comes a page at a time, newest first: `before` is the position of the earliest message shown.
export function inboxDetail(workspace, thread, actor, canSend, before) {
  ensureRead(thread, actor);
  const state = thread.inbox ?? {};
  const row = summary(workspace, thread, actor);
  const notes = (state.notes ?? []).filter(note => note.from === actor.id || note.to === actor.id).slice(-100)
    .map(({ requestId, ...note }) => note);
  const now = Date.now();
  const replyWindow = thread.messages.some(message => {
    const time = Date.parse(message.at);
    return message.direction === 'incoming' && time <= now && now - time < 24 * 60 * 60 * 1000;
  });
  return {
    ...row, ...transcriptPage(thread.messages, before),
    notes, timeline: (state.history ?? []).slice(-100), draft: thread.draft?.text ?? '',
    members: actor.members, teams: actor.teams, agency: Boolean(actor.agency),
    canManage: can(actor, 'thread.team', holdersOf.thread(row, actor)), canEdit: inHand(thread, actor),
    canReply: Boolean(canSend && replyWindow && !row.closedAt && inHand(thread, actor, 'thread.reply') && thread.handoff?.status === 'owned'),
    replyStatus: !canSend ? 'WhatsApp sending is unavailable in this workspace.' :
      !replyWindow ? 'The WhatsApp reply window has closed.' : '',
    canTake: writes(actor) && !row.closedAt && (actor.agency
      ? (!row.ownerId || inHand(thread, actor)) && teamIncludes(actor, row.teamId, actor.id) && (row.ownerId !== actor.id || thread.handoff?.status !== 'owned')
      : thread.handoff?.status !== 'owned'),
    mentionedMembers: writes(actor) ? actor.members.filter(member => member.id !== actor.id && canReadThread(thread, asMember(actor, member)))
      .map(({ id, name }) => ({ id, name })) : []
  };
}

export function applyInboxAction(workspace, thread, actor, data) {
  ensureRead(thread, actor);
  const state = inboxState(thread);
  const { teamId, ownerId } = assignment(thread, actor);
  // Marking a chat read is a member's own state; everything else changes the chat.
  if (data.action !== 'read' && !writes(actor)) throw new HttpError(403, 'Read-only members cannot change conversations.');
  switch (data.action) {
    case 'read': {
      const incoming = thread.messages.filter(row => row.direction === 'incoming');
      const requested = incoming.findIndex(row => row.id === data.incomingId);
      const seen = incoming.findIndex(row => row.id === state.readBy[actor.id]);
      if (requested <= seen) return false;
      state.readBy[actor.id] = data.incomingId;
      return;
    }
    case 'take':
      if (state.closedAt) throw new HttpError(409, 'Reopen this conversation first.');
      if (ownerId && ownerId !== actor.id && !inHand(thread, actor)) throw new HttpError(409, 'Another agent has taken this conversation.');
      if (actor.agency && !teamIncludes(actor, teamId, actor.id)) throw new HttpError(409, 'Assign the conversation to a member of this team.');
      if (actor.agency) state.ownerId = actor.id;
      if (ownerId !== state.ownerId || thread.handoff?.status !== 'owned') {
        addEvent(state, 'taken', actor, { ownerId: state.ownerId ?? '' });
        recordActivity(workspace, { type: 'takeover', source: 'whatsapp', recordId: thread.id, contact: thread.contact, actor: 'agent', actorId: actor.id });
      }
      pauseForAgent(thread);
      return;
    case 'assign': {
      requireOwner(thread, actor);
      if (!actor.agency) throw new HttpError(400, 'Assignments are available in agency workspaces.');
      if (state.closedAt) throw new HttpError(409, 'Reopen this conversation before reassigning it.');
      const targetTeam = data.teamId ?? teamId;
      const targetOwner = data.ownerId ?? '';
      if (targetTeam && !actor.teams.some(row => row.id === targetTeam)) throw new HttpError(400, 'Choose an active team.');
      if (targetOwner && (!actor.members.some(row => row.id === targetOwner) || !teamIncludes(actor, targetTeam, targetOwner))) {
        throw new HttpError(400, 'Choose an active member of this team.');
      }
      if (targetTeam !== teamId && !(can(actor, 'thread.team', { teamId }) && can(actor, 'thread.team', { teamId: targetTeam }))) {
        throw new HttpError(403, 'An agency manager can move the conversation between inboxes.');
      }
      if (targetOwner === ownerId && targetTeam === teamId) return false;
      Object.assign(state, { ownerId: targetOwner, teamId: targetTeam });
      if (targetOwner) pauseForAgent(thread);
      else {
        thread.paused = true;
        delete thread.pendingReply;
        thread.handoff = { ...thread.handoff, status: 'waiting', manual: thread.handoff?.manual ?? true };
      }
      addEvent(state, 'assigned', actor, { ownerId: targetOwner, teamId: targetTeam });
      return;
    }
    case 'close':
      requireOwner(thread, actor);
      if (state.closedAt) return false;
      close(thread, state, actor);
      recordActivity(workspace, { type: 'resolved', source: 'whatsapp', recordId: thread.id, contact: thread.contact, actor: 'agent', actorId: actor.id });
      return;
    case 'reopen':
      requireOwner(thread, actor);
      if (!state.closedAt) return false;
      delete state.closedAt;
      if (ownerId) pauseForAgent(thread);
      addEvent(state, 'reopened', actor);
      return;
    case 'link': {
      requireOwner(thread, actor);
      const person = workspace.contacts.find(row => row.id === data.contactId && !row.archivedAt);
      const lead = data.leadId && workspace.leads.find(row => row.id === data.leadId && canSeeLead(row, actor));
      if (!person || (data.leadId && (!lead || lead.contactId !== person.id))) throw new HttpError(400, 'Choose an active contact and one of their visible enquiries.');
      if (state.contactId === person.id && state.leadId === (lead?.id ?? '')) return false;
      state.contactId = person.id;
      state.leadId = lead?.id ?? '';
      addEvent(state, 'linked', actor);
      return;
    }
    case 'mention': {
      if (!actor.agency) throw new HttpError(400, 'Private notes are available in agency workspaces.');
      const recipient = actor.members.find(row => row.id === data.to && row.id !== actor.id);
      if (!recipient || !canReadThread(thread, asMember(actor, recipient))) {
        throw new HttpError(400, 'Choose a teammate who already has access to this conversation.');
      }
      const text = typeof data.text === 'string' ? data.text.trim() : '';
      if (!text || text.length > 800 || typeof data.requestId !== 'string' || !/^[a-f\d-]{36}$/i.test(data.requestId)) {
        throw new HttpError(400, 'Enter a private note of 1 to 800 characters.');
      }
      if (state.notes.some(note => note.from === actor.id && note.requestId === data.requestId)) return false;
      state.notes.push({ from: actor.id, to: recipient.id, text, requestId: data.requestId, at: new Date().toISOString() });
      return;
    }
    default: throw new HttpError(400, 'Choose an inbox action.');
  }
}

export function authorizeWhatsApp(thread, actor, action) {
  if (thread.excluded && action === 'include-chat' && can(actor, 'thread.team', handHolders(thread)(assignment(thread, actor)))) return;
  ensureRead(thread, actor);
  if (!writes(actor)) throw new HttpError(403, 'Read-only members cannot change conversations.');
  if (action === 'reply') {
    if (thread.inbox?.closedAt) throw new HttpError(409, 'Reopen the conversation before replying.');
    requireOwner(thread, actor, 'thread.reply');
  } else if (action === 'take-over') {
    if (actor.agency) {
      if (thread.inbox?.closedAt) throw new HttpError(409, 'Reopen this conversation first.');
      const { ownerId, teamId } = assignment(thread, actor);
      if ((ownerId && ownerId !== actor.id && !inHand(thread, actor)) || !teamIncludes(actor, teamId, actor.id)) {
        throw new HttpError(409, 'This conversation is assigned elsewhere.');
      }
      if (ownerId !== actor.id) {
        const state = inboxState(thread);
        state.ownerId = actor.id;
        addEvent(state, 'taken', actor, { ownerId: actor.id });
      }
    }
  } else {
    requireOwner(thread, actor);
    if (action === 'resolve' && actor.agency && !thread.inbox?.closedAt && thread.handoff?.status === 'owned') {
      const state = inboxState(thread);
      state.closedAt = new Date().toISOString();
      addEvent(state, 'closed', actor);
    }
    if (action === 'resume' && thread.inbox?.closedAt) {
      throw new HttpError(409, 'Reopen this conversation in Inbox before returning it to Sylon.');
    }
  }
}
