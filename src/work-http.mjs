import { randomUUID } from 'node:crypto';
import { dealDocuments } from './documents.mjs';
import { fieldLocks, recordNotes } from './feature-registry.mjs';
import { HttpError } from './listing-details.mjs';
import { canReadThread } from './inbox.mjs';
import { canSeeLead } from './lead-routing.mjs';
import { historyQuery, recordActivity } from './history.mjs';
import { localDay } from './overview.mjs';
import { pageOf, pageSizes } from './paging.mjs';
import { agentFilter, can, holdersOf, must, writes } from './permissions.mjs';
import { actOnTask, applyChecklist, calendarVisible, canReadWork, clean, queue, requireManager, revision, safeWorkLinks,
  saveChecklist, saveDeal, saveGoal, savePipeline, saveTask, workRevision, workRow, workView } from './work.mjs';
import { leadRecommendations, listCsv, listFilters, listResults, report, reportCsv, saveList, visibleLists } from './work-insights.mjs';

const route = /^\/api\/(tasks|deals|pipelines|follow-up|reports|goals|recommendations|templates|checklists|handover|catch-up)(?:\/([\w-]+)|([.]csv))?$/;

function sendCsv(response, filename, body) {
  response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + filename + '"' });
  response.end(body);
}

const recapTypes = new Set([
  'reply_sent', 'reply_delivered', 'reply_failed', 'reply_unconfirmed', 'draft_prepared', 'handoff', 'resolved'
]);

function catchUp(state, actor, query) {
  const today = localDay();
  const visible = state.whatsappThreads.filter(row => canReadThread(row, actor));
  const inbox = visible.filter(row => !row.inbox?.closedAt && row.handoff?.status !== 'resolved' &&
    (['waiting', 'owned'].includes(row.handoff?.status) || row.draft || row.messages.at(-1)?.direction === 'incoming'));
  const kind = row => row.handoff?.urgent && row.handoff?.status === 'waiting' ? 'urgent'
    : row.handoff?.status === 'waiting' ? 'handoff' : row.draft ? 'draft' : row.handoff?.status === 'owned' ? 'owned' : 'incoming';
  const order = ['urgent', 'handoff', 'draft', 'incoming', 'owned'];
  const latest = new Map(visible.map(row => [row.id, row.messages.findLast(message => message.direction === 'incoming')?.at || '']));
  inbox.sort((a, b) => order.indexOf(kind(a)) - order.indexOf(kind(b)) ||
    latest.get(b.id).localeCompare(latest.get(a.id)) || a.id.localeCompare(b.id));
  const tasks = queue(state, actor, today).filter(row => row.due && row.due <= today);
  const leads = state.leads.filter(row => row.kind === 'enquiry' && row.status === 'open' && canSeeLead(row, actor))
    .sort((a, b) => Number(Boolean(b.escalatedAt)) - Number(Boolean(a.escalatedAt)) ||
      (a.responseDueAt || '').localeCompare(b.responseDueAt || '') || a.id.localeCompare(b.id));
  const visibleQueue = inbox.slice(0, 8);
  const threads = new Set(visibleQueue.map(row => row.id));
  const linked = new Set(visibleQueue.map(row => row.inbox?.leadId).filter(Boolean));
  const accessible = new Set(visible.map(row => row.id));
  const dates = new URLSearchParams([...query].filter(([key]) => key === 'from' || key === 'to'));
  const { rows } = historyQuery({ activity: (state.activity ?? []).filter(row =>
    row.source === 'whatsapp' && accessible.has(row.recordId) && recapTypes.has(row.type)) }, dates);
  const counts = new Map();
  for (const row of rows) counts.set(row.type, (counts.get(row.type) ?? 0) + 1);
  const newest = [...latest.values()].sort().at(-1);
  return {
    period: { from: dates.get('from') || '', to: dates.get('to') || '' },
    latestMessageAt: newest || null,
    totals: { inbox: inbox.length, tasks: tasks.length, leads: leads.length },
    inbox: visibleQueue.map(row => ({ id: row.id, name: row.contact, kind: kind(row), at: latest.get(row.id) })),
    tasks: tasks.slice(0, 6).map(({ id, title, due, priority }) => ({ id, title, due, priority })),
    leads: leads.filter(row => !threads.has(row.whatsappThreadId) && !linked.has(row.id)).slice(0, 6)
      .map(row => ({ id: row.id, name: row.name, overdue: Boolean(row.escalatedAt && !row.firstResponseAt), due: row.firstResponseAt ? '' : row.responseDueAt })),
    summary: [...recapTypes].map(type => ({ type, count: counts.get(type) ?? 0 })),
    recent: rows.slice(0, 6).map(({ id, type, source, recordId, contact, actor: who, createdAt }) =>
      ({ id, type, source, recordId, contact, actor: who, createdAt }))
  };
}

export function templateView(state, actor) {
  return state.replyTemplates.filter(row => row.shared || row.ownerId === actor.id);
}

function templates(state, data, actor) {
  const original = data.copyId && templateView(state, actor).find(row => row.id === data.copyId);
  if (data.copyId && !original) throw new HttpError(404, 'Template not found.');
  if (data.shared) requireManager(actor, 'list.share');
  if (!writes(actor)) throw new HttpError(403, 'Read-only members cannot add templates.');
  const text = clean(original?.text ?? data.text, 'a template', 1800, true);
  const tokens = [...text.matchAll(/\{\{([^{}]+)\}\}/g)].map(match => match[1].trim());
  if (tokens.some(token => !['contact', 'agent', 'listing', 'viewing'].includes(token))) {
    throw new HttpError(400, 'Use contact, agent, listing or viewing variables.');
  }
  const row = { id: randomUUID(), ownerId: actor.id, shared: data.shared === true,
    name: clean(data.name, 'a template name', 80, true), text };
  state.replyTemplates.push(row);
  return row;
}

function templatePreview(state, data, actor) {
  const row = templateView(state, actor).find(row => row.id === data.templateId);
  if (!row) throw new HttpError(404, 'Template not found.');
  const thread = data.threadId && state.whatsappThreads.find(row => row.id === data.threadId && canReadThread(row, actor));
  if (data.threadId && !thread) throw new HttpError(404, 'Conversation not found.');
  const lead = thread && state.leads.find(row => (row.id === thread.inbox?.leadId || row.whatsappThreadId === thread.id) && canSeeLead(row, actor));
  const values = {
    contact: thread && (state.contacts.find(row => row.id === (thread.inbox?.contactId || lead?.contactId))?.name || thread.contact),
    listing: thread && state.listings.find(row => row.id === (thread.listingId || lead?.listingId))?.title,
    agent: actor.members.find(row => row.id === actor.id)?.name || (!actor.agency ? 'Sylon agent' : '')
  };
  const missing = new Set();
  const text = row.text.replace(/\{\{([^{}]+)\}\}/g, (_, key) => {
    const name = key.trim();
    if (!values[name]) missing.add(name);
    return values[name] || '«' + name + '»';
  });
  return { text, missing: [...missing] };
}

function workContext(state, row, actor) {
  const dealTasks = state.tasks.filter(task => task.dealId === row.id);
  return {
    documents: dealDocuments(state, row.id),
    documentActivity: can(actor, 'deal.documents', holdersOf.work(row)) ? state.documentAudit.filter(entry => entry.dealId === row.id).slice(-20).reverse() : [],
    reviews: dealTasks.filter(task => task.kind === 'Document review').map(task => ({
      id: canReadWork(task, actor) ? task.id : '',
      title: canReadWork(task, actor) ? task.title : 'Assigned document review', due: task.due, ownerId: task.ownerId,
      completedAt: task.completedAt, outcome: task.completedAt ? task.outcome : '',
      documentId: task.documentId, ...(canReadWork(task, actor) && task.reviewNote ? { note: task.reviewNote } : {})
    })),
    tasks: dealTasks.filter(task => canReadWork(task, actor)).map(task => workView(state, task, actor)),
    appointments: state.calendar.filter(event => event.dealId === row.id && calendarVisible(state, event, actor))
      .map(event => safeWorkLinks(state, event, actor))
  };
}

export function workLinks(state, key, id, actor) {
  return {
    tasks: queue(state, actor).filter(row => row[key] === id).slice(0, 30).map(({ id, title, due }) => ({ id, title, due })),
    deals: state.deals.filter(row => row[key] === id && canReadWork(row, actor, 'deal.view') && row.outcome !== 'Archived').slice(0, 30)
      .map(({ id, title, stage }) => ({ id, title, stage })),
    appointments: state.calendar.filter(row => row[key] === id && calendarVisible(state, row, actor)).slice(0, 30)
      .map(({ id, title, date }) => ({ id, title, date }))
  };
}

export function rekeyWorkContact(state, primary, duplicate) {
  for (const row of [...state.tasks, ...state.deals, ...state.calendar]) {
    if (row.contactId === duplicate) row.contactId = primary;
    if (row.participantIds?.includes(duplicate)) row.participantIds = [...new Set(row.participantIds.map(id => id === duplicate ? primary : id))]
      .filter(id => id !== row.contactId);
  }
}

export function createWorkHttp({ input, reply }) {
  return async function workHttp(request, response, pathname, query, { store, getActor, scopedUpdate }) {
    const match = pathname.match(route);
    if (!match) return false;
    const [, type, id, csv] = match;
    if (request.method === 'GET') {
      const state = store.snapshot();
      const actor = getActor();
      // Each member says whether this person may hand them work (F6), so the owner picker offers only those.
      const members = actor.members.map(member => ({ ...member, assignable: can(actor, 'work.assign', { members: [member.id] }) }));
      if (type === 'tasks') {
        if (id) {
          const task = workRow(state.tasks, id, actor, 'Task');
          const deal = state.deals.find(row => row.id === task.dealId);
          const documents = task.dealId ? dealDocuments(state, task.dealId).filter(row => deal &&
            (canReadWork(deal, actor, 'deal.view') || (task.kind === 'Document review' && !task.completedAt && task.documentId === row.id))) : [];
          reply(response, 200, { row: workView(state, task, actor), documents, documentDealId: documents.length ? task.dealId : '', members });
        }
        else {
          // `owner` (F7) keeps one member's tasks: someone within the asker's reach.
          const owner = agentFilter(actor, query.get('owner') ?? '');
          const rows = (query.get('status') === 'completed' ? state.tasks.filter(row => row.completedAt && canReadWork(row, actor)) : queue(state, actor))
            .filter(row => !owner || row.ownerId === owner);
          const page = pageOf(rows, query, pageSizes.tasks);
          reply(response, 200, { ...page, rows: page.rows.map(row => workView(state, row, actor)), today: localDay(), members });
        }
      } else if (type === 'deals') {
        if (id) {
          const row = workRow(state.deals, id, actor, 'Deal');
          reply(response, 200, { row: workView(state, row, actor), ...workContext(state, row, actor), members, pipelines: state.pipelines,
            locks: fieldLocks(state, 'deal', row, actor) });
        } else {
          const owner = agentFilter(actor, query.get('owner') ?? '');
          const rows = state.deals.filter(row => canReadWork(row, actor, 'deal.view') &&
            (!query.get('pipeline') || row.pipelineId === query.get('pipeline')) &&
            (!owner || row.ownerId === owner) &&
            (!query.get('stage') || row.stage === query.get('stage')) &&
            (query.get('outcome') === 'all' ? true : row.outcome === (query.get('outcome') || 'Open')));
          const page = pageOf(rows, query, pageSizes.deals);
          // Features add short lines to a deal card (a next date, open conditions).
          const card = row => {
            const notes = recordNotes(state, 'deal', row, actor);
            return { ...workView(state, row, actor), ...(notes.length ? { cardLines: notes } : {}) };
          };
          reply(response, 200, { ...page, rows: page.rows.map(card), pipelines: state.pipelines, members });
        }
      } else if (type === 'follow-up') {
        const lists = visibleLists(state, actor);
        const selected = query.get('list');
        const list = selected && lists.find(row => row.id === selected);
        if (selected && !list) throw new HttpError(404, 'Saved list not found.');
        const filters = listFilters(list?.filters ?? Object.fromEntries(query));
        const rows = listResults(state, actor, filters);
        if (csv) {
          requireManager(actor, 'contact.export');
          sendCsv(response, 'sylon-follow-up.csv', listCsv(rows));
        } else reply(response, 200, { ...pageOf(rows, query, pageSizes.followUp), count: rows.length, lists, filters, members, pinned: state.pinnedLists[actor.id] ?? [] });
      } else if (type === 'reports') {
        const data = report(state, actor, query);
        if (csv) {
          requireManager(actor, 'report.export');
          sendCsv(response, 'sylon-report.csv', reportCsv(data));
        } else {
          // The page shows the first rows of each list with their totals; the CSV export has every row.
          const first = rows => rows.slice(0, pageSizes.reportRows);
          const qualifying = rows => rows ? { qualifying: rows.slice(0, 200), qualifyingTotal: rows.length } : {};
          const { responses, ...shown } = data;
          reply(response, 200, { ...shown, leads: first(data.leads), deals: first(data.deals), appointments: first(data.appointments),
            counts: { leads: data.leads.length, deals: data.deals.length, appointments: data.appointments.length },
            ...qualifying(data.qualifying), goals: data.goals.map(goal => ({ ...goal, ...qualifying(goal.qualifying) })), members, teams: actor.teams });
        }
      } else if (type === 'recommendations') {
        // `open` is how long the queue is, so the page can leave suggestions out of a short one.
        reply(response, 200, { rows: leadRecommendations(state, actor),
          open: state.leads.filter(row => row.kind === 'enquiry' && row.status === 'open' && canSeeLead(row, actor)).length });
      } else if (type === 'handover' && id) {
        // Open work a member holds, for a manager about to remove them; within the manager's branch.
        must(actor, 'handover.view', holdersOf.member(id), 'Agency management access required.');
        if (!actor.members.some(member => member.id === id && member.role !== 'principal')) throw new HttpError(404, 'Agency member not found.');
        reply(response, 200, {
          tasks: state.tasks.filter(row => row.ownerId === id && !row.completedAt).length,
          deals: state.deals.filter(row => row.ownerId === id && row.outcome === 'Open').length,
          leads: state.leads.filter(row => row.ownerId === id && row.status === 'open' && !row.deletedAt).length,
          chats: state.whatsappThreads.filter(row => !row.excluded && row.inbox?.ownerId === id && !row.inbox?.closedAt).length,
          appointments: state.calendar.filter(row => row.ownerId === id && row.status === 'Scheduled').length,
          // Listings where they are the listing agent (F5); a manager reassigns them on the Listings page.
          listings: state.listings.filter(row => row.ownerId === id && !['Sold'].includes(row.status)).length
        });
      } else if (type === 'catch-up') {
        reply(response, 200, catchUp(state, actor, query));
      } else if (type === 'checklists') {
        requireManager(actor);
        const versions = Object.fromEntries(Object.entries(state.dealChecklists).map(([id, items]) => [id, revision(items)]));
        reply(response, 200, { checklists: state.dealChecklists, versions, emptyVersion: revision([]) });
      } else if (type === 'templates') {
        reply(response, 200, { rows: templateView(state, actor) });
      } else throw new HttpError(405, 'Method not allowed.');
      return true;
    }

    if (request.method !== 'POST' && request.method !== 'PUT') throw new HttpError(405, 'Method not allowed.');
    const data = await input(request);
    if (type === 'tasks' && !id && data.title === undefined) throw new HttpError(400, 'Enter a task title.');
    const key = request.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || !/^[\w-]{16,100}$/.test(key))) throw new HttpError(400, 'Invalid save identifier.');
    const signature = key ? revision([pathname, request.method, request.headers['if-match'], data]) : '';
    let result;
    if (type === 'templates' && id === 'preview') {
      result = templatePreview(store.snapshot(), data, getActor());
    } else {
      await scopedUpdate(state => {
        const actor = getActor();
        const replay = key && state.workWrites.find(entry => entry.actorId === actor.id && entry.key === key);
        if (replay) {
          if (replay.signature !== signature) throw new HttpError(409, 'This save identifier was already used.');
          if ((type === 'tasks' || type === 'deals') && !state[type].some(row => row.id === replay.result.id && canReadWork(row, actor))) {
            throw new HttpError(404, 'Record not found.');
          }
          result = replay.result;
          return false;
        }
        if (type === 'tasks' || type === 'deals') {
          const rows = state[type];
          const label = type === 'tasks' ? 'Task' : 'Deal';
          const previous = id && workRow(rows, id, actor, label);
          // Seeing a task or deal is not enough to change it (read-only members, team leaders outside their team).
          if (previous) must(actor, type === 'tasks' ? 'task.edit' : 'deal.edit', holdersOf.work(previous), 'You can view this ' + label.toLowerCase() + ' but not change it.');
          const previousOutcome = previous?.outcome;
          const version = request.headers['if-match'];
          if (version && (!previous || version !== '"' + workRevision(previous) + '"')) throw new HttpError(412, label + ' changed. Reload before saving.');
          if (type === 'tasks' && id && request.method === 'POST') result = actOnTask(state, previous, data, actor);
          else if (type === 'deals' && id && request.method === 'POST' && data.action === 'checklist') result = applyChecklist(state, previous, actor);
          else if ((!id && request.method === 'POST') || (id && request.method === 'PUT')) {
            result = type === 'tasks' ? saveTask(state, data, actor, previous) : saveDeal(state, data, actor, previous);
          } else throw new HttpError(405, 'Method not allowed.');
          const eventType = type === 'tasks' && data.action === 'complete' ? 'task_completed' :
            type === 'deals' && result.outcome === 'Won' && previousOutcome !== 'Won' ? 'deal_won' : '';
          if (eventType) recordActivity(state, { type: eventType, source: type, recordId: result.id,
            contact: state.contacts.find(row => row.id === result.contactId)?.name, actor: 'agent', actorId: actor.id });
        } else if (type === 'pipelines') result = savePipeline(state, { ...data, id }, actor);
        else if (type === 'follow-up' && id && ['pin', 'unpin'].includes(data.action)) {
          if (!visibleLists(state, actor).some(row => row.id === id)) throw new HttpError(404, 'Saved list not found.');
          const pinned = state.pinnedLists[actor.id] ?? [];
          state.pinnedLists[actor.id] = data.action === 'pin' ? [...new Set([...pinned, id])] : pinned.filter(value => value !== id);
          result = { id };
        } else if (type === 'follow-up' && !id) result = saveList(state, data, actor);
        else if (type === 'goals' && !id) result = saveGoal(state, data, actor);
        else if (type === 'checklists' && !id) result = saveChecklist(state, data, actor);
        else if (type === 'templates' && !id) result = templates(state, data, actor);
        else if (type === 'recommendations' && id) {
          if (!state.leads.some(row => row.id === id && canSeeLead(row, actor))) throw new HttpError(404, 'Enquiry not found.');
          const existing = state.leadPriorities[actor.id] ?? [];
          if (!['dismiss', 'restore', 'prioritise'].includes(data.action)) throw new HttpError(400, 'Choose a recommendation action.');
          state.leadPriorities[actor.id] = data.action === 'dismiss' ? [...new Set([...existing, id])] : existing.filter(key => key !== id);
          const overrides = state.leadPriorityOverrides[actor.id] ?? [];
          state.leadPriorityOverrides[actor.id] = data.action === 'prioritise' ? [...new Set([...overrides, id])] : overrides.filter(value => value !== id);
          result = { id };
        } else throw new HttpError(405, 'Method not allowed.');
        if (key) state.workWrites = [...state.workWrites, { key, signature, actorId: actor.id, result: { id: result.id } }].slice(-500);
      });
      result = { id: result.id };
    }
    reply(response, 200, result);
    return true;
  };
}
