import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { localDay } from './overview.mjs';
import { canSeeLead } from './lead-routing.mjs';
import { canReadThread } from './inbox.mjs';
import { actOnTask, canReadWork, revision } from './work.mjs';
import { workflowRuns } from './workflows.mjs';
import { can, holdersOf, writes } from './permissions.mjs';

const lifetime = 5 * 60_000;
// Alerts are for work in a member's hands; unowned work alerts those who may act on it.
const own = (row, actor) => row.ownerId === actor.id || (!row.ownerId && can(actor, 'task.edit', holdersOf.work(row)));
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const dismissed = (state, actor) => new Set(Array.isArray(state.workflowAlerts?.[actor.id]) ? state.workflowAlerts[actor.id] : []);

export function eligibleAlerts(state, actor, now = new Date()) {
  const today = localDay(now);
  const rows = [];
  const add = (type, record, legacy, details, identity = record) => rows.push({
    ...details, id: type + ':' + record.id + ':' + fingerprint(identity), recordId: record.id, legacyId: legacy
  });
  for (const row of state.tasks.filter(row => !row.completedAt && row.due && row.due <= today && own(row, actor) && canReadWork(row, actor))) {
    add('task', row, 'task:' + row.id + ':' + row.due, {
      page: 'tasks', label: row.due < today ? 'Task overdue' : 'Task due today', detail: row.title,
      due: row.due, priority: row.priority === 'Urgent' || row.due < today ? 'urgent' : 'normal',
      version: revision(row), canSnooze: row.kind !== 'Document review' && can(actor, 'task.edit', holdersOf.work(row)), order: row.due < today ? 1 : 4
    });
  }
  for (const row of state.leads.filter(row => row.kind === 'enquiry' && row.status === 'open' && own(row, actor) && canSeeLead(row, actor))) {
    // Someone already contacted is no longer waiting for a first answer.
    const late = row.escalatedAt && !row.firstResponseAt;
    add('lead', row, 'lead:' + row.id + ':' + (row.escalatedAt || row.ownerId), {
      page: 'leads', label: late ? 'Response overdue' : 'Open enquiry', detail: row.name || 'Enquiry',
      due: row.firstResponseAt ? row.receivedAt : row.responseDueAt || row.receivedAt, priority: late ? 'urgent' : 'normal', order: late ? 0 : 5
    });
  }
  for (const row of state.whatsappThreads.filter(row => row.handoff?.status === 'waiting' && canReadThread(row, actor))) {
    add('inbox', row, 'inbox:' + row.id + ':' + row.handoff.messageId, {
      page: 'inbox', label: 'Conversation needs review', detail: row.contact,
      priority: row.handoff.urgent ? 'urgent' : 'normal', order: row.handoff.urgent ? 0 : 2
    }, { handoff: row.handoff, contact: row.contact, listingId: row.listingId,
      assignment: { ownerId: row.inbox?.ownerId, teamId: row.inbox?.teamId, contactId: row.inbox?.contactId, leadId: row.inbox?.leadId },
      incoming: row.messages.findLast(message => message.direction === 'incoming') });
  }
  for (const row of workflowRuns(state, actor, new URLSearchParams(), { all: true }).filter(row => row.status === 'failed' || (writes(actor) && row.history.some(item => item.status === 'draft' && !item.review)))) {
    add('workflow', row, 'workflow:' + row.id + ':' + row.history.length, {
      page: 'workflows', label: row.status === 'failed' ? 'Workflow needs attention' : 'Draft to review', detail: row.name,
      priority: row.status === 'failed' ? 'urgent' : 'normal', order: row.status === 'failed' ? 2 : 6
    });
  }
  return rows.sort((a, b) => a.order - b.order || (a.due || '').localeCompare(b.due || '') || a.id.localeCompare(b.id));
}

function publicRows(rows) {
  return rows.map(({ legacyId, order, ...row }) => row);
}

export function alertView(state, actor, now = new Date()) {
  const hidden = dismissed(state, actor);
  const visible = eligibleAlerts(state, actor, now).filter(row => !hidden.has(row.id) && !hidden.has(row.legacyId));
  return { rows: publicRows(visible.slice(0, 80)), total: visible.length };
}

function ledger(state, actor, now) {
  state.alertOperations ??= {};
  const rows = (state.alertOperations[actor.id] ?? []).filter(row => now.valueOf() - Date.parse(row.at) < lifetime);
  state.alertOperations[actor.id] = rows;
  return state.alertOperations[actor.id];
}

export function applyAlertAction(state, actor, data, now = new Date()) {
  const action = data.action || 'dismiss';
  if (!['dismiss', 'clear', 'undo', 'snooze'].includes(action)) throw new HttpError(400, 'Choose an alert action.');
  const requestId = data.requestId;
  if (requestId !== undefined && (typeof requestId !== 'string' || !/^[\w-]{16,100}$/.test(requestId))) throw new HttpError(400, 'Invalid alert request identifier.');
  const signature = fingerprint([action, data.id, data.version, data.token, data.issuedAt]);
  const operations = ledger(state, actor, now);
  const replay = requestId && operations.find(row => row.requestId === requestId);
  if (replay) {
    if (replay.signature !== signature) throw new HttpError(409, 'This alert request identifier has already been used.');
    return { ...alertView(state, actor, now), ...replay.result };
  }
  if (data.issuedAt !== undefined && (!Number.isFinite(Date.parse(data.issuedAt)) || Math.abs(now.valueOf() - Date.parse(data.issuedAt)) > lifetime)) throw new HttpError(409, 'This alert action expired. Refresh alerts before trying again.');
  if (operations.length >= 2000) throw new HttpError(429, 'Too many alert actions. Wait a few minutes before trying again.');
  const eligible = eligibleAlerts(state, actor, now);
  const hidden = dismissed(state, actor);
  // Keep at most the current revision of each eligible record. Clearing a large
  // queue must not evict earlier dismissals and make them appear again.
  const kept = new Set(eligible.filter(row => hidden.has(row.id) || hidden.has(row.legacyId)).map(row => row.id));
  state.workflowAlerts ??= {};
  let changed = 0;
  let undoToken;
  let undo;
  if (action === 'undo') {
    if (typeof data.token !== 'string') throw new HttpError(400, 'Choose an alert action to undo.');
    const original = operations.find(row => row.token === data.token);
    if (!original || original.used) throw new HttpError(409, 'That undo is no longer available.');
    if (original.undo?.taskId) {
      const row = state.tasks.find(row => row.id === original.undo.taskId);
      if (!row || !own(row, actor) || !canReadWork(row, actor, 'task.edit')) throw new HttpError(404, 'Task not found.');
      if (row.completedAt || revision(row) !== original.undo.version) throw new HttpError(409, 'The task changed. Open it to review the latest details.');
      row.due = original.undo.due;
      (row.history ??= []).push({ action: 'snooze-undone', by: actor.id, at: now.toISOString(), due: row.due });
      changed = 1;
    } else {
      const eligibleIds = new Set(eligible.map(row => row.id));
      for (const id of original.undo?.ids ?? []) if (eligibleIds.has(id) && kept.delete(id)) changed++;
    }
    original.used = true;
  } else if (action === 'snooze') {
    const requestedId = typeof data.id === 'string' && data.id.startsWith('task:') ? data.id.split(':')[1] : '';
    const current = state.tasks.find(row => row.id === requestedId && own(row, actor) && canReadWork(row, actor));
    if (current && typeof data.version === 'string' && revision(current) !== data.version) throw new HttpError(412, 'The task changed. Refresh alerts before trying again.');
    const alert = eligible.find(row => row.id === data.id && !kept.has(row.id));
    if (!alert || alert.page !== 'tasks' || !alert.canSnooze) throw new HttpError(404, 'This task reminder is unavailable.');
    const row = state.tasks.find(row => row.id === alert.recordId);
    if (typeof data.version !== 'string' || revision(row) !== data.version) throw new HttpError(412, 'The task changed. Refresh alerts before trying again.');
    const due = localDay(new Date(Date.parse(localDay(now) + 'T12:00:00Z') + 86_400_000));
    const previousDue = row.due;
    actOnTask(state, row, { action: 'snooze', due }, actor, now);
    undo = { taskId: row.id, due: previousDue, version: revision(row) };
    changed = 1;
  } else {
    if (action === 'dismiss' && (typeof data.id !== 'string' || data.id.length > 300)) throw new HttpError(400, 'Choose an alert to dismiss.');
    const selected = eligible.filter(row => !kept.has(row.id) && (action === 'clear' || row.id === data.id || row.legacyId === data.id));
    const ids = selected.map(row => row.id);
    ids.forEach(id => kept.add(id));
    changed = ids.length;
    if (changed) undo = { ids };
  }
  state.workflowAlerts[actor.id] = [...kept];
  const result = { saved: true, changed };
  if (undo) {
    undoToken = randomUUID();
    result.undoToken = undoToken;
  }
  operations.push({ requestId, signature, token: undoToken, undo, used: false, at: now.toISOString(), result });
  state.alertOperations[actor.id] = operations;
  return { ...alertView(state, actor, now), ...result };
}
