import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { validDate, localDay } from './overview.mjs';
import { canAccessLead, canSeeLead } from './lead-routing.mjs';
import { canReadThread } from './inbox.mjs';
import { normalizePhone } from './contacts.mjs';
import { byId } from './record-index.mjs';
import { commissionOnSave } from './feature-registry.mjs';
import { can, fullAccess, holdersOf, must, scopeOf } from './permissions.mjs';

export const defaultPipelines = [
  { id: 'sales', name: 'Sales', stages: ['Enquiry', 'Viewing', 'Offer', 'Transfer'] },
  { id: 'rentals', name: 'Rentals', stages: ['Enquiry', 'Viewing', 'Application', 'Lease'] }
];
export const taskTypes = ['Follow-up', 'Call', 'Viewing', 'Document review'];
export const dealOutcomes = ['Open', 'Won', 'Lost', 'Archived'];
const recurrences = ['', 'Weekly', 'Monthly'];
const metricTypes = ['worked', 'viewings', 'won'];
const priorities = ['Normal', 'Urgent'];
const error = (status, message) => new HttpError(status, message);
export const revision = row => createHash('sha256').update(JSON.stringify(row)).digest('hex');
export function workRevision({ documents, ...fields }) {
  return revision(fields);
}

export function normalizeWork(state) {
  state.tasks ??= [];
  for (const row of state.tasks) {
    row.due = validDate(row.due) ? row.due : validDate(row.dueDate) ? row.dueDate : '';
    row.history ??= [];
    row.kind = taskTypes.includes(row.kind) ? row.kind : 'Follow-up';
    row.priority = priorities.includes(row.priority) ? row.priority : 'Normal';
    row.completedAt ??= '';
    row.ownerId ??= '';
  }
  state.deals ??= [];
  state.pipelines ??= structuredClone(defaultPipelines);
  state.savedLists ??= [];
  state.goals ??= [];
  state.workWrites ??= [];
  state.replyTemplates ??= [];
  state.dealChecklists ??= {};
  state.leadPriorities ??= {};
  state.leadPriorityOverrides ??= {};
  state.pinnedLists ??= {};
  // Each member's list filters (F7), by member id and page.
  state.savedFilters ??= {};
}

export function clean(value, label, limit = 120, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
    throw error(400, 'Enter ' + label + ' of ' + (required ? '1 to ' : 'up to ') + limit + ' characters.');
  }
  return value.trim();
}

function date(value, label, required = false) {
  const result = clean(value, label, 10, required);
  if (result && (!validDate(result) || result < '2000-01-01' || result > '2099-12-31')) throw error(400, 'Choose a valid ' + label + '.');
  return result;
}

function option(value, options, label) {
  if (!options.includes(value)) throw error(400, 'Choose a valid ' + label + '.');
  return value;
}

// Pipelines, stage checklists and goals are the agency's settings.
export function requireManager(actor, action = 'work.settings') {
  must(actor, action, undefined, 'Agency management access required.');
}

export function ownerFor(actor, value, previous) {
  const id = value ?? previous ?? actor.id;
  // Agents keep work themselves, team leaders hand it round their team, managers round their branch or the agency.
  if (id !== previous && !can(actor, 'work.assign', { members: [id] })) throw error(403, 'Only managers can reassign work.');
  if (id && id !== 'local' && id !== previous && !actor.members.some(row => row.id === id)) throw error(400, 'Choose an active agent.');
  if (id === 'local' && actor.agency) throw error(400, 'Choose an active agent.');
  return id;
}

export function recordRef(rows, id, label, visible = () => true) {
  if (id == null || id === '') return undefined;
  const row = rows.find(entry => entry.id === id && visible(entry));
  if (!row) throw error(400, 'Choose a ' + label + ' you can access.');
  return row;
}

export function canReadWork(row, actor, action = 'task.view') {
  return can(actor, action, holdersOf.work(row));
}

function sourceRefs(state, data, previous, actor, allowDeal) {
  const incoming = (key, rows, label, visible) => {
    const id = data[key] ?? previous?.[key] ?? '';
    if (id && data[key] === undefined && previous) return rows.find(row => row.id === id);
    return recordRef(rows, id, label, visible);
  };
  const lead = incoming('leadId', state.leads, 'lead', row => canSeeLead(row, actor));
  const thread = incoming('threadId', state.whatsappThreads, 'conversation', row => canReadThread(row, actor));
  const deal = allowDeal ? incoming('dealId', state.deals, 'deal', row => canReadWork(row, actor)) : null;
  const contactId = data.contactId || lead?.contactId || thread?.inbox?.contactId || deal?.contactId || (data.contactId === '' ? '' : previous?.contactId) || '';
  const listingId = data.listingId || lead?.listingId || thread?.listingId || deal?.listingId || (data.listingId === '' ? '' : previous?.listingId) || '';
  if (data.contactId !== undefined || !previous) recordRef(state.contacts, contactId, 'contact', row => !row.archivedAt);
  recordRef(state.listings, listingId, 'listing');
  if (lead?.contactId && contactId && lead.contactId !== contactId) throw error(400, 'The lead belongs to a different contact.');
  if (thread?.inbox?.contactId && contactId && thread.inbox.contactId !== contactId) throw error(400, 'The conversation belongs to a different contact.');
  if (deal?.contactId && contactId && deal.contactId !== contactId) throw error(400, 'The deal belongs to a different contact.');
  if (deal?.leadId && lead && deal.leadId !== lead.id) throw error(400, 'Choose the lead linked to this deal.');
  return { contactId, listingId, leadId: lead?.id ?? '', ...(allowDeal ? { threadId: thread?.id ?? '', dealId: deal?.id ?? '' } : {}) };
}

function event(row, actor, action, now, values = {}) {
  row.history.push({ action, by: actor.id, at: now.toISOString(), ...values });
}

export function workRow(rows, id, actor, label) {
  const row = rows.find(row => row.id === id && canReadWork(row, actor));
  if (!row) throw error(404, label + ' not found.');
  return row;
}

export function visibleWorkActivity(state, actor) {
  return (state.activity ?? []).filter(event => {
    if (event.source === 'calendar') { const row = byId(state.calendar).get(event.recordId); return Boolean(row && calendarVisible(state, row, actor)); }
    if (event.source === 'tasks' || event.source === 'deals') { const row = byId(state[event.source]).get(event.recordId); return Boolean(row && canReadWork(row, actor)); }
    return true;
  });
}

export function workView(state, row, actor) {
  const { documents, ...fields } = row;
  const { leadId, threadId, dealId } = visibleLinks(state, row, actor);
  return {
    ...fields, leadId, ...(Object.hasOwn(row, 'threadId') ? { threadId, dealId } : {}),
    documentLabel: row.documentLabel ?? '',
    contactName: byId(state.contacts).get(row.contactId)?.name ?? '',
    listingName: byId(state.listings).get(row.listingId)?.title ?? '', version: workRevision(row)
  };
}

export function saveTask(state, data, actor, previous, now = new Date()) {
  if (previous?.completedAt) throw error(409, 'Reopen the task before editing it.');
  const kind = option(data.kind ?? previous?.kind ?? 'Follow-up', taskTypes, 'task type');
  const refs = sourceRefs(state, data, previous, actor, true);
  const documentId = kind === 'Document review' ? (data.documentId ?? previous?.documentId ?? '') : '';
  if (documentId) {
    const deal = state.deals.find(row => row.id === refs.dealId);
    const keepsAttachment = previous?.kind === 'Document review' && previous.documentId === documentId && previous.dealId === refs.dealId;
    if (!deal || (!canReadWork(deal, actor) && !keepsAttachment) || !deal.documents?.some(row => row.id === documentId)) {
      throw error(400, 'Choose a PDF you can access on this deal.');
    }
  }
  const result = {
    ...previous, ...refs, documentId, id: previous?.id ?? randomUUID(), title: clean(data.title ?? previous?.title, 'a task title', 120, true),
    kind, priority: option(data.priority ?? previous?.priority ?? 'Normal', priorities, 'priority'),
    due: date(data.due ?? previous?.due, 'due date', true), repeat: option(data.repeat ?? previous?.repeat ?? '', recurrences, 'recurrence'),
    ownerId: ownerFor(actor, data.ownerId, previous?.ownerId), notes: clean(data.notes ?? previous?.notes, 'notes', 2000),
    documentLabel: kind === 'Document review' ? clean(data.documentLabel ?? previous?.documentLabel, 'document name', 120) : '',
    createdAt: previous?.createdAt ?? now.toISOString(), completedAt: '', history: previous?.history ?? []
  };
  if (kind === 'Document review' && !result.dealId) throw error(400, 'Link this review to a deal.');
  event(result, actor, previous ? 'edited' : 'created', now);
  replace(state.tasks, previous, result);
  return result;
}

function nextDate(due, repeat) {
  const current = new Date(due + 'T00:00:00Z');
  if (repeat === 'Weekly') current.setUTCDate(current.getUTCDate() + 7);
  else {
    const day = current.getUTCDate();
    current.setUTCDate(1);
    current.setUTCMonth(current.getUTCMonth() + 1);
    const last = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 0)).getUTCDate();
    current.setUTCDate(Math.min(day, last));
  }
  return current.toISOString().slice(0, 10);
}

export function actOnTask(state, row, data, actor, now = new Date()) {
  if (data.action === 'reopen') {
    if (!row.completedAt) throw error(409, 'The task is already open.');
    if (row.nextTaskId) throw error(409, 'The next occurrence was already created.');
    row.completedAt = '';
    delete row.reviewNote;
    event(row, actor, 'reopened', now);
  } else {
    if (row.completedAt) throw error(409, 'The task has already been completed.');
    if (data.action === 'snooze') {
      const due = date(data.due, 'new due date', true);
      if (due <= localDay(now)) throw error(400, 'Choose a future date.');
      row.due = due;
      event(row, actor, 'snoozed', now);
    } else if (data.action === 'complete') {
      row.completedAt = now.toISOString();
      row.completedBy = actor.id;
      row.outcome = row.kind === 'Document review'
        ? option(data.outcome, ['Approved', 'Changes requested'], 'review decision') : 'Completed';
      const note = row.kind === 'Document review' ? clean(data.reviewNote, 'review notes', 1500) : '';
      if (note) row.reviewNote = note;
      event(row, actor, 'completed', now, { outcome: row.outcome, ...(note ? { note } : {}) });
      if (row.repeat) {
        const next = { ...row, id: randomUUID(), due: nextDate(row.due, row.repeat), createdAt: row.completedAt,
          history: [], completedAt: '', outcome: '' };
        if (next.due <= '2099-12-31') {
          delete next.nextTaskId;
          delete next.reviewNote;
          row.nextTaskId = next.id;
          event(next, actor, 'recurring', now);
          state.tasks.push(next);
        }
      }
    } else throw error(400, 'Choose a task action.');
  }
  return row;
}

export function saveChecklist(state, data, actor) {
  requireManager(actor);
  const pipeline = state.pipelines.find(row => row.id === data.pipelineId && row.stages.includes(data.stage));
  if (!pipeline || !Array.isArray(data.items) || data.items.length > 12) throw error(400, 'Choose a pipeline stage and up to 12 review items.');
  const id = pipeline.id + ':' + data.stage;
  const previous = state.dealChecklists[id] ?? [];
  if (data.version !== undefined && data.version !== revision(previous)) throw error(412, 'This checklist changed. Reopen it to load the latest items.');
  const items = data.items.map(item => {
    const title = clean(item?.title, 'a review title', 120, true);
    const prior = previous.find(row => row.title.toLowerCase() === title.toLowerCase());
    return { title, days: item.days, ownerId: ownerFor(actor, item.ownerId || '', prior?.ownerId) };
  });
  if (items.some(item => !Number.isInteger(item.days) || item.days < 0 || item.days > 365)) throw error(400, 'Choose a review deadline from 0 to 365 days.');
  if (new Set(items.map(item => item.title.toLowerCase())).size !== items.length) throw error(400, 'Use a different title for each review item.');
  state.dealChecklists[id] = items;
  return { id };
}

export function applyChecklist(state, row, actor, now = new Date()) {
  const items = state.dealChecklists[row.pipelineId + ':' + row.stage] ?? [];
  const added = [];
  for (const item of items) {
    const stamp = row.pipelineId + ':' + row.stage + ':' + item.title.toLowerCase();
    if (state.tasks.some(task => task.dealId === row.id && task.checklistItem === stamp)) continue;
    const due = new Date(localDay(now) + 'T00:00:00Z');
    due.setUTCDate(due.getUTCDate() + item.days);
    const ownerId = item.ownerId && actor.members.some(member => member.id === item.ownerId) ? item.ownerId : row.ownerId;
    const task = saveTask(state, {
      title: item.title, due: due.toISOString().slice(0, 10), kind: 'Document review', priority: 'Urgent',
      dealId: row.id, ownerId
    }, fullAccess(actor), null, now);
    task.checklistItem = stamp;
    added.push(task.id);
  }
  if (!added.length) throw error(409, 'There are no new review items for this stage.');
  event(row, actor, 'checklist', now);
  return row;
}

function replace(rows, previous, row) {
  if (previous) rows[rows.indexOf(previous)] = row;
  else rows.push(row);
}

export function queue(state, actor, today = localDay()) {
  return state.tasks.filter(row => !row.completedAt && canReadWork(row, actor))
    .sort((a, b) => Number(Boolean(b.due && b.due < today)) - Number(Boolean(a.due && a.due < today)) ||
      Number(b.priority === 'Urgent') - Number(a.priority === 'Urgent') || a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
}

function amount(value, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 100_000_000_000_000) throw error(400, 'Enter a valid ' + label + ' in cents.');
  return value;
}

export function saveDeal(state, data, actor, previous, now = new Date()) {
  const refs = sourceRefs(state, data, previous, actor, false);
  const pipelineId = data.pipelineId ?? previous?.pipelineId ?? 'sales';
  const pipeline = state.pipelines.find(row => row.id === pipelineId);
  if (!pipeline) throw error(400, 'Choose a valid pipeline.');
  const stage = option(data.stage ?? previous?.stage ?? pipeline.stages[0], pipeline.stages, 'pipeline stage');
  const outcome = option(data.outcome ?? previous?.outcome ?? 'Open', dealOutcomes, 'deal outcome');
  const value = amount(data.value ?? previous?.value ?? 0, 'deal value');
  const commission = amount(commissionOnSave(state, { previous, data, value, actor }) ?? data.commission ?? previous?.commission ?? 0, 'commission');
  if (commission > value) throw error(400, value ? 'Commission cannot exceed the deal value.' : 'Add the deal value before the commission.');
  const row = {
    ...previous, ...refs, id: previous?.id ?? randomUUID(), title: clean(data.title ?? previous?.title, 'a deal title', 120, true),
    pipelineId, stage, outcome, ownerId: ownerFor(actor, data.ownerId, previous?.ownerId), value, commission,
    expectedClose: date(data.expectedClose ?? previous?.expectedClose, 'expected close date'),
    notes: clean(data.notes ?? previous?.notes, 'notes', 2000), history: previous?.history ?? [],
    createdAt: previous?.createdAt ?? now.toISOString(), stageAt: previous?.stageAt ?? now.toISOString(),
    closedAt: previous?.closedAt ?? '', updatedAt: now.toISOString()
  };
  const document = clean(data.documentUrl ?? previous?.documentUrl, 'document link', 1024);
  if (document) {
    let url;
    try { url = new URL(document); } catch { throw error(400, 'Enter a valid HTTPS link to a document.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) throw error(400, 'Enter a valid HTTPS link to a document.');
  }
  row.documentUrl = document;
  if (!row.contactId && !row.listingId) throw error(400, 'Link a contact or listing to this deal.');
  const raw = data.participantIds ?? previous?.participantIds ?? [];
  if (!Array.isArray(raw) || raw.length > 15) throw error(400, 'Choose up to 15 participants.');
  row.participantIds = [...new Set(raw.filter(id => id !== row.contactId))];
  for (const id of row.participantIds) recordRef(state.contacts, id, 'participant', person => !person.archivedAt || previous?.participantIds.includes(id));
  if (!previous || previous.stage !== stage || previous.pipelineId !== pipelineId) {
    row.stageAt = now.toISOString();
    event(row, actor, 'stage', now, { stage, pipelineId });
  }
  if (outcome !== (previous?.outcome ?? 'Open')) {
    row.closedAt = outcome === 'Open' ? '' : now.toISOString();
    row.closedOwnerId = outcome === 'Open' ? '' : row.ownerId;
    event(row, actor, 'outcome', now, { outcome, ownerId: row.ownerId });
  }
  replace(state.deals, previous, row);
  return row;
}

export function savePipeline(state, data, actor) {
  requireManager(actor);
  const row = state.pipelines.find(row => row.id === data.id);
  if (!row) throw error(404, 'Pipeline not found.');
  const name = clean(data.name, 'a pipeline name', 40, true);
  if (!Array.isArray(data.stages) || data.stages.length < 1 || data.stages.length > 12) throw error(400, 'Enter 1 to 12 stages.');
  const stages = data.stages.map(stage => clean(stage, 'a stage name', 40, true));
  if (new Set(stages.map(stage => stage.toLowerCase())).size !== stages.length) throw error(400, 'Use a different name for each stage.');
  if (row.stages.some(stage => !stages.includes(stage) && state.dealChecklists[row.id + ':' + stage]?.length)) {
    throw error(409, 'Clear the stage checklist before removing or renaming the stage.');
  }
  if (state.deals.some(deal => deal.pipelineId === row.id && !stages.includes(deal.stage))) {
    throw error(409, 'Move deals out of a stage before removing or renaming it.');
  }
  Object.assign(row, { name, stages });
  return row;
}

export function saveGoal(state, data, actor) {
  requireManager(actor);
  const ownerId = ownerFor(actor, data.ownerId || '');
  const metric = option(data.metric, metricTypes, 'goal metric');
  const from = date(data.from, 'start date', true);
  const to = date(data.to, 'end date', true);
  if (from > to || !Number.isSafeInteger(data.target) || data.target < 1 || data.target > 10000) throw error(400, 'Choose a valid period and a target from 1 to 10,000.');
  const goal = { id: randomUUID(), ownerId, metric, from, to, target: data.target };
  if (state.goals.some(row => row.ownerId === ownerId && row.metric === metric && row.from === from && row.to === to)) {
    throw error(409, 'A goal already uses this agent, metric and period.');
  }
  state.goals.push(goal);
  return goal;
}

// A record's lead, thread and deal links, blank where the actor cannot see the linked record.
function visibleLinks(state, links, actor) {
  const lead = byId(state.leads).get(links.leadId);
  const thread = byId(state.whatsappThreads).get(links.threadId);
  const deal = byId(state.deals).get(links.dealId);
  return {
    leadId: lead && canSeeLead(lead, actor) ? links.leadId : '',
    threadId: thread && canReadThread(thread, actor) ? links.threadId : '',
    dealId: deal && canReadWork(deal, actor) ? links.dealId : ''
  };
}

export function safeWorkLinks(state, links, actor) {
  return { ...links, ...visibleLinks(state, links, actor) };
}

export function calendarVisible(state, row, actor) {
  if (!can(actor, 'appointment.view', holdersOf.appointment(row))) return false;
  // Agency-wide viewers see every appointment; others also need its linked enquiry, chat and deal in reach.
  if (scopeOf(actor, 'appointment.view') === 'agency') return true;
  return (!row.leadId || state.leads.some(lead => lead.id === row.leadId && canAccessLead(lead, actor))) &&
    (!row.threadId || state.whatsappThreads.some(thread => thread.id === row.threadId && canReadThread(thread, actor))) &&
    (!row.dealId || state.deals.some(deal => deal.id === row.dealId && canReadWork(deal, actor)));
}

export function calendarWorkRefs(state, data, previous, actor) {
  // A shared (unowned) appointment stays shared unless a manager names an agent for it (F7).
  return { ...sourceRefs(state, data, previous, actor, true), ownerId: previous && !previous.ownerId && !data.ownerId ? '' : ownerFor(actor, data.ownerId, previous?.ownerId) };
}

export function canSendToContact(state, thread) {
  const linkedId = thread.inbox?.contactId || (state.leads ?? []).find(lead => lead.id === thread.inbox?.leadId || lead.whatsappThreadId === thread.id)?.contactId;
  let phone = '';
  // A WhatsApp sender is digits with their country code, so it is never read as a local number.
  try { phone = normalizePhone(/^[1-9]/.test(thread.sender ?? '') ? '+' + thread.sender : thread.sender); } catch (problem) { if (!(problem instanceof HttpError)) throw problem; }
  return !(state.contacts ?? []).some(person => (person.id === linkedId || (phone && person.phones?.includes(phone))) && person.blockedChannels?.includes('WhatsApp'));
}
