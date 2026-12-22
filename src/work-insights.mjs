import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { canSeeLead } from './lead-routing.mjs';
import { canReadThread } from './inbox.mjs';
import { contactStages } from './contacts.mjs';
import { localDay, validDate } from './overview.mjs';
import { csvRows } from './history.mjs';
import { calendarVisible, canReadWork, clean, queue, requireManager, workView } from './work.mjs';
import { byId, groupBy } from './record-index.mjs';
import { can, holdersOf } from './permissions.mjs';

export const starterLists = [
  { id: 'new', name: 'New contacts', filters: { stage: 'New' } },
  { id: 'due', name: 'Follow-up due', filters: { due: 'due' } },
  { id: 'active', name: 'Recent enquiries', filters: { enquiry: 'recent' } },
  { id: 'reactivated', name: 'Reactivated leads', filters: { enquiry: 'recent', lastContact: 'stale' } },
  { id: 'nurture', name: 'Long-term follow-up', filters: { stage: 'Nurture' } }
];

export function listFilters(data = {}) {
  const result = Object.fromEntries(['owner', 'stage', 'source', 'tag', 'area', 'lastContact', 'enquiry', 'due'].map(key => [key, clean(data[key], key)]));
  if ((result.stage && !contactStages.includes(result.stage)) ||
      !['', 'missing', 'recent', 'stale'].includes(result.lastContact) ||
      !['', 'recent', 'open'].includes(result.enquiry) || !['', 'due', 'overdue'].includes(result.due)) {
    throw new HttpError(400, 'Choose valid follow-up filters.');
  }
  return result;
}

function since(today, days) {
  return new Date(Date.parse(today + 'T00:00:00Z') - days * 86400000).toISOString().slice(0, 10);
}

export function visibleLists(state, actor) {
  return [...starterLists, ...state.savedLists.filter(row => row.shared || row.ownerId === actor.id)];
}

export function saveList(state, data, actor) {
  if (data.shared) requireManager(actor, 'list.share');
  const row = { id: randomUUID(), name: clean(data.name, 'a list name', 80, true), ownerId: actor.id, shared: data.shared === true, filters: listFilters(data.filters) };
  if (visibleLists(state, actor).some(list => list.name.toLowerCase() === row.name.toLowerCase())) throw new HttpError(409, 'A list already uses this name.');
  state.savedLists.push(row);
  return row;
}

export function listResults(state, actor, filters, today = localDay()) {
  const leads = state.leads.filter(row => canSeeLead(row, actor));
  const tasks = queue(state, actor, today);
  const threads = state.whatsappThreads.filter(row => canReadThread(row, actor));
  const recent = since(today, 7);
  const leadsByContact = groupBy(leads, lead => lead.contactId);
  const tasksByContact = groupBy(tasks, task => task.contactId);
  const conversationsByContact = groupBy(state.conversations, item => item.contactId);
  const threadsByContact = groupBy(threads, thread => thread.inbox?.contactId);
  const threadsById = new Map(threads.map(thread => [thread.id, thread]));
  const listingsById = byId(state.listings);
  // Follow-up lists show the contacts in a member's reach: theirs, unowned ones and those linked to work they can see.
  return state.contacts.filter(row => !row.archivedAt && (!row.ownerId || can(actor, 'task.view', holdersOf.work(row)) ||
    leadsByContact.has(row.id) || tasksByContact.has(row.id))).flatMap(row => {
    const enquiries = leadsByContact.get(row.id) ?? [];
    const followups = tasksByContact.get(row.id) ?? [];
    const conversations = conversationsByContact.get(row.id) ?? [];
    const contactThreads = new Set([...threadsByContact.get(row.id) ?? [], ...enquiries.map(lead => threadsById.get(lead.whatsappThreadId)).filter(Boolean)]);
    const humanContact = [
      ...[...contactThreads].flatMap(thread => thread.messages.filter(message => message.direction === 'agent' && ['accepted', 'sent', 'delivered'].includes(message.delivery)).map(message => message.at)),
      ...enquiries.map(lead => lead.firstResponseAt)
    ].filter(Boolean).sort().at(-1) ?? '';
    const day = humanContact ? localDay(new Date(humanContact)) : '';
    const geography = [...enquiries.map(lead => lead.territory), ...conversations.map(item => listingsById.get(item.listingId)?.area)].filter(Boolean);
    const matches = (!filters.owner || (filters.owner === 'unassigned' ? !row.ownerId : row.ownerId === filters.owner)) &&
      (!filters.stage || row.stage === filters.stage) &&
      (!filters.source || [row.source, ...enquiries.map(lead => lead.source)].some(x => x.toLowerCase().includes(filters.source.toLowerCase()))) &&
      (!filters.tag || row.tags.some(tag => tag.toLowerCase() === filters.tag.toLowerCase())) &&
      (!filters.area || geography.some(area => area.toLowerCase().includes(filters.area.toLowerCase()))) &&
      (!filters.lastContact || (filters.lastContact === 'missing' ? !day : filters.lastContact === 'recent' ? day >= recent : Boolean(day && day < recent))) &&
      (!filters.enquiry || enquiries.some(lead => filters.enquiry === 'open' ? lead.status === 'open' : localDay(new Date(lead.receivedAt)) >= recent)) &&
      (!filters.due || followups.some(task => task.due && (filters.due === 'due' ? task.due <= today : task.due < today)) ||
        conversations.some(item => validDate(item.followUp) && (filters.due === 'due' ? item.followUp <= today : item.followUp < today)));
    return matches ? [{ id: row.id, name: row.name, stage: row.stage, source: row.source, ownerId: row.ownerId,
      lastContact: humanContact, taskId: followups[0]?.id ?? '', leadId: enquiries[0]?.id ?? '' }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function listCsv(rows) {
  return csvRows([['name', 'stage', 'source', 'last_human_contact'], ...rows.map(row => [row.name, row.stage, row.source, row.lastContact])]);
}

function range(query, today) {
  const from = query.get('from') || since(today, 29);
  const to = query.get('to') || today;
  if (!validDate(from) || !validDate(to) || from > to) throw new HttpError(400, 'Choose a valid report period.');
  return { from, to };
}

function inPeriod(value, period) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return false;
  const day = value.length === 10 ? value : localDay(new Date(timestamp));
  return day >= period.from && day <= period.to;
}

function firstResponse(lead, messages) {
  const received = Date.parse(lead.receivedAt);
  const history = messages.filter(message => Date.parse(message.at) >= received)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const successful = message => ['accepted', 'sent', 'delivered'].includes(message.delivery);
  const agent = history.find(message => message.direction === 'agent' && successful(message));
  const manual = Date.parse(lead.firstResponseAt) >= received ? lead.firstResponseAt : '';
  const byAgent = agent && (!manual || Date.parse(agent.at) <= Date.parse(manual));
  const firstHuman = byAgent ? agent.at : manual;
  const reply = firstHuman ? [
    history.find(message => message.direction === 'incoming' && Date.parse(message.at) > Date.parse(firstHuman))?.at,
    lead.lastEmailReplyAt
  ].filter(at => Date.parse(at) > Date.parse(firstHuman)).sort((a, b) => Date.parse(a) - Date.parse(b))[0] : '';
  return {
    firstHuman,
    responseOwnerId: firstHuman ? (byAgent ? agent.agentId : lead.firstResponseOwnerId) ?? lead.ownerId ?? '' : '',
    responseKind: firstHuman ? byAgent ? 'WhatsApp' : 'Recorded follow-up' : '',
    automated: history.find(message => message.direction === 'sylon' && successful(message))?.at ?? '',
    reply: reply ?? ''
  };
}

function metricRows(responses, viewings, wins) {
  return {
    worked: responses.map(row => ({ page: 'leads', id: row.id, label: row.name, at: row.firstHuman, ownerId: row.responseOwnerId })),
    viewings: viewings.map(row => ({ page: 'agenda', id: row.id, label: row.title, at: row.completedAt || row.date, ownerId: row.completedOwnerId || row.ownerId })),
    won: wins.map(row => ({ page: 'deals', id: row.id, label: row.title, at: row.closedAt, ownerId: row.closedOwnerId ?? row.ownerId }))
  };
}

export function report(state, actor, query, today = localDay()) {
  const period = range(query, today);
  const team = query.get('team') || '';
  const owner = query.get('owner') || '';
  const source = query.get('source') || '';
  const stage = query.get('stage') || '';
  const metric = query.get('metric') || '';
  if (team && !actor.teams.some(row => row.id === team)) throw new HttpError(400, 'Choose an existing team.');
  const memberIds = actor.teams.find(row => row.id === team)?.memberIds ?? [];
  const selectOwner = id => (!team || memberIds.includes(id)) && (!owner || (owner === 'unassigned' ? !id : id === owner));
  const visibleLeads = state.leads.filter(lead => lead.kind === 'enquiry' && canSeeLead(lead, actor));
  const leadSources = new Map(visibleLeads.map(row => [row.id, row.source]));
  const selectSource = row => !source || leadSources.get(row.leadId) === source;
  const messagesByLead = new Map();
  const leadByThread = new Map();
  for (const lead of visibleLeads) {
    if (!lead.whatsappThreadId) continue;
    const ids = leadByThread.get(lead.whatsappThreadId) ?? [];
    ids.push(lead.id);
    leadByThread.set(lead.whatsappThreadId, ids);
  }
  for (const thread of state.whatsappThreads) {
    if (!canReadThread(thread, actor)) continue;
    const ids = thread.inbox?.leadId ? [thread.inbox.leadId] : leadByThread.get(thread.id) ?? [];
    for (const id of ids) {
      const messages = messagesByLead.get(id) ?? [];
      for (const message of thread.messages) messages.push(message);
      messagesByLead.set(id, messages);
    }
  }
  const responseRows = visibleLeads.map(lead => ({
    id: lead.id, name: lead.name || 'Enquiry', source: lead.source, ownerId: lead.ownerId, receivedAt: lead.receivedAt,
    ...firstResponse(lead, messagesByLead.get(lead.id) ?? [])
  }));
  const visibleDeals = state.deals.filter(row => canReadWork(row, actor));
  const visibleAppointments = state.calendar.filter(row => calendarVisible(state, row, actor));
  const allMetrics = metricRows(responseRows.filter(row => row.firstHuman),
    visibleAppointments.filter(row => row.kind === 'Viewing' && row.status === 'Completed'),
    visibleDeals.filter(row => row.outcome === 'Won'));
  const deals = visibleDeals.filter(row => (!stage || row.stage === stage) && selectSource(row));
  const closed = deals.filter(row => row.outcome === 'Won' && selectOwner(row.closedOwnerId ?? row.ownerId) && inPeriod(row.closedAt, period));
  const convertedLeads = new Set(closed.map(row => row.leadId));
  const leadRows = responseRows.filter(row => selectOwner(row.ownerId) && (!source || row.source === source) && inPeriod(row.receivedAt, period))
    .map(row => ({ ...row, won: convertedLeads.has(row.id) }));
  const responses = responseRows.filter(row => selectOwner(row.responseOwnerId) && (!source || row.source === source) && inPeriod(row.firstHuman, period));
  const appointments = visibleAppointments.filter(row => selectSource(row) &&
    (row.status === 'Completed'
      ? selectOwner(row.completedOwnerId || row.ownerId) && inPeriod(row.completedAt || row.date, period)
      : selectOwner(row.ownerId) && inPeriod(row.date, period)));
  const viewings = appointments.filter(row => row.kind === 'Viewing' && row.status === 'Completed');
  const activeDeals = deals.filter(row => selectOwner(row.ownerId));
  // Open pipeline still to close: expected on or after the period start (a report looks back, closings look ahead).
  const projected = activeDeals.filter(row => row.outcome === 'Open' && (!row.expectedClose || String(row.expectedClose).slice(0, 10) >= period.from));
  const scopedDeals = [...new Map([...closed, ...projected, ...activeDeals.filter(row => row.outcome !== 'Won' && inPeriod(row.createdAt, period))]
    .map(row => [row.id, row])).values()];
  const times = leadRows.filter(row => row.firstHuman).map(row => (Date.parse(row.firstHuman) - Date.parse(row.receivedAt)) / 60000).sort((a, b) => a - b);
  const midpoint = Math.floor(times.length / 2);
  const median = !times.length ? null : times.length % 2 ? times[midpoint] : (times[midpoint - 1] + times[midpoint]) / 2;
  const sources = [...new Set(leadRows.map(row => row.source))].sort().map(name => {
    const rows = leadRows.filter(row => row.source === name);
    return { name, leads: rows.length, answered: rows.filter(row => row.firstHuman).length, won: rows.filter(row => row.won).length };
  });
  const activeMetrics = metricRows(responses, viewings, closed);
  const agents = [...new Set([...leadRows.map(row => row.ownerId), ...Object.values(activeMetrics).flat().map(row => row.ownerId)])].map(id => ({
    id, leads: leadRows.filter(row => row.ownerId === id).length, answered: responses.filter(row => row.responseOwnerId === id).length,
    viewings: viewings.filter(row => (row.completedOwnerId || row.ownerId) === id).length,
    won: closed.filter(row => (row.closedOwnerId ?? row.ownerId) === id).length
  }));
  const goals = state.goals.filter(goal => can(actor, 'task.view', holdersOf.work(goal)) && (!goal.ownerId ? !owner && !team : selectOwner(goal.ownerId)) &&
    goal.from <= period.to && goal.to >= period.from).map(goal => {
    const qualifying = (allMetrics[goal.metric] ?? []).filter(row => (!goal.ownerId || row.ownerId === goal.ownerId) && inPeriod(row.at, goal))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return { ...goal, actual: qualifying.length, ...(query.get('goal') === goal.id ? { qualifying } : {}) };
  });
  if (query.get('goal') && !goals.some(goal => goal.id === query.get('goal'))) throw new HttpError(404, 'Goal not found in this view.');
  if (metric && !Object.hasOwn(activeMetrics, metric)) throw new HttpError(400, 'Choose a report metric.');
  return {
    period, sources, goals, agents, leads: leadRows, appointments, responses,
    filters: { sources: [...new Set(visibleLeads.map(row => row.source).filter(Boolean))].sort(),
      owners: [...new Set([...responseRows.map(row => row.ownerId), ...Object.values(allMetrics).flat().map(row => row.ownerId),
        ...visibleDeals.map(row => row.ownerId), ...visibleAppointments.map(row => row.ownerId)])].filter(Boolean),
      stages: [...new Set(state.pipelines.flatMap(row => row.stages))] },
    ...(metric ? { qualifying: activeMetrics[metric] } : {}),
    deals: scopedDeals.map(row => {
      const start = Date.parse(row.stageAt);
      const end = Date.parse(today + 'T23:59:59+02:00');
      return { ...workView(state, row, actor), daysInStage: Number.isFinite(start) ? Math.max(0, Math.floor((end - start) / 86400000)) : null };
    }),
    totals: { leads: leadRows.length, answered: leadRows.filter(row => row.firstHuman).length, median, won: closed.length,
      responses: responses.length, automated: leadRows.filter(row => row.automated).length, twoWay: leadRows.filter(row => row.reply).length,
      projected: projected.length, commission: closed.reduce((sum, row) => sum + row.commission, 0),
      projectedValue: projected.reduce((sum, row) => sum + row.value, 0), viewings: viewings.length, converted: leadRows.filter(row => row.won).length }
  };
}

export function reportCsv(report) {
  const { totals, period } = report;
  const header = ['section', 'name_or_id', 'leads', 'human_response', 'won', 'stage', 'outcome', 'days_in_stage', 'value_cents',
    'commission_cents', 'completed_viewings', 'automation_accepted', 'two_way', 'median_response_minutes', 'converted_leads',
    'period_start', 'period_end', 'goal_target', 'goal_actual', 'first_human_at', 'automated_at', 'client_reply_at',
    'response_agent', 'projected_deals', 'source', 'agent', 'response_kind', 'event_at', 'responses_in_period'];
  const record = (section, name, values) => {
    const columns = { section, name_or_id: name, period_start: period.from, period_end: period.to, ...values };
    return header.map(key => columns[key]);
  };
  return csvRows([
    header,
    record('total', 'Enquiry cohort and period outcomes', { leads: totals.leads, human_response: totals.answered, won: totals.won,
      value_cents: totals.projectedValue, commission_cents: totals.commission, completed_viewings: totals.viewings,
      automation_accepted: totals.automated, two_way: totals.twoWay, median_response_minutes: totals.median, converted_leads: totals.converted,
      projected_deals: totals.projected, responses_in_period: totals.responses }),
    ...report.sources.map(row => record('source', row.name, { leads: row.leads, human_response: row.answered, won: row.won })),
    ...report.agents.map(row => record('agent', row.id || 'Unassigned', { leads: row.leads, human_response: row.answered, won: row.won, completed_viewings: row.viewings })),
    ...report.leads.map(row => record('enquiry', row.id, { source: row.source, agent: row.ownerId, first_human_at: row.firstHuman,
      automated_at: row.automated, client_reply_at: row.reply, response_agent: row.responseOwnerId, response_kind: row.responseKind, event_at: row.receivedAt, won: Number(row.won) })),
    ...report.responses.map(row => record('first_response', row.id, { source: row.source, response_agent: row.responseOwnerId, response_kind: row.responseKind, event_at: row.firstHuman })),
    ...report.appointments.map(row => record('appointment', row.id, { outcome: row.status, event_at: row.completedAt || row.date,
      agent: row.completedOwnerId || row.ownerId })),
    ...report.deals.map(row => record('deal', row.id, { stage: row.stage, outcome: row.outcome, days_in_stage: row.daysInStage,
      value_cents: row.value, commission_cents: row.commission,
      agent: row.outcome === 'Won' ? row.closedOwnerId ?? row.ownerId : row.ownerId, event_at: row.closedAt })),
    ...report.goals.map(row => record('goal', row.metric, { agent: row.ownerId, period_start: row.from, period_end: row.to,
      goal_target: row.target, goal_actual: row.actual }))
  ]);
}

export function leadRecommendations(state, actor, today = localDay()) {
  const outstanding = queue(state, actor, today);
  return state.leads.filter(row => row.kind === 'enquiry' && row.status === 'open' && canSeeLead(row, actor) && !state.leadPriorities[actor.id]?.includes(row.id))
    .flatMap(lead => {
      const due = outstanding.find(task => task.leadId === lead.id && task.due && task.due <= today);
      const manual = state.leadPriorityOverrides[actor.id]?.includes(lead.id) ?? false;
      const reason = manual ? 'Prioritised by you' : lead.escalatedAt && !lead.firstResponseAt ? 'First response is overdue' : due ? 'Linked follow-up is due' : localDay(new Date(lead.receivedAt)) === today ? 'New enquiry today' : '';
      return reason ? [{ id: lead.id, name: lead.name || 'Enquiry', reason, manual, responseDueAt: lead.firstResponseAt ? '' : lead.responseDueAt, taskId: due?.id ?? '',
        rank: lead.escalatedAt && !lead.firstResponseAt ? 0 : manual ? 1 : due ? 2 : 3 }] : [];
    }).sort((a, b) => a.rank - b.rank).slice(0, 6);
}
