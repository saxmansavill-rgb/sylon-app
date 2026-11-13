import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { canSeeLead } from './lead-routing.mjs';
import { canReadThread } from './inbox.mjs';
import { contactStages } from './contacts.mjs';
import { localDay, validDate } from './overview.mjs';
import { csvRows } from './history.mjs';
import { calendarVisible, canReadWork, clean, queue, requireManager, workView } from './work.mjs';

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
  if (data.shared) requireManager(actor);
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
  return state.contacts.filter(row => !row.archivedAt && (actor.manage || !row.ownerId || row.ownerId === actor.id ||
    leads.some(lead => lead.contactId === row.id) || tasks.some(task => task.contactId === row.id))).flatMap(row => {
    const enquiries = leads.filter(lead => lead.contactId === row.id);
    const followups = tasks.filter(task => task.contactId === row.id);
    const conversations = state.conversations.filter(item => item.contactId === row.id);
    const humanContact = [
      ...threads.filter(thread => thread.inbox?.contactId === row.id || enquiries.some(lead => lead.whatsappThreadId === thread.id))
        .flatMap(thread => thread.messages.filter(message => message.direction === 'agent' && ['accepted', 'sent', 'delivered'].includes(message.delivery)).map(message => message.at)),
      ...enquiries.map(lead => lead.firstResponseAt)
    ].filter(Boolean).sort().at(-1) ?? '';
    const day = humanContact ? localDay(new Date(humanContact)) : '';
    const geography = [...enquiries.map(lead => lead.territory), ...conversations.map(item => state.listings.find(x => x.id === item.listingId)?.area)].filter(Boolean);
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

function contactThread(thread, lead) {
  const name = thread.inbox?.leadId;
  if (name) return name === lead.id;
  return thread.id === lead.whatsappThreadId;
}

export function report(state, actor, query, today = localDay()) {
  const period = range(query, today);
  const team = query.get('team') || '';
  const owner = query.get('owner') || '';
  const source = query.get('source') || '';
  const stage = query.get('stage') || '';
  if (team && !actor.teams.some(row => row.id === team)) throw new HttpError(400, 'Choose an existing team.');
  const memberIds = actor.teams.find(row => row.id === team)?.memberIds ?? [];
  const selectOwner = id => (!team || memberIds.includes(id)) && (!owner || (owner === 'unassigned' ? !id : id === owner));
  const visibleLeads = state.leads.filter(lead => lead.kind === 'enquiry' && canSeeLead(lead, actor));
  const leads = visibleLeads.filter(lead => selectOwner(lead.ownerId) && (!source || lead.source === source) && inPeriod(lead.receivedAt, period));
  const threads = state.whatsappThreads.filter(row => canReadThread(row, actor));
  const deals = state.deals.filter(row => canReadWork(row, actor) && selectOwner(row.ownerId) && (!stage || row.stage === stage) &&
    (!source || visibleLeads.some(lead => lead.id === row.leadId && lead.source === source)));
  const appointments = state.calendar.filter(row => calendarVisible(state, row, actor) && selectOwner(row.ownerId) && inPeriod(row.date, period) &&
    (!source || visibleLeads.some(lead => lead.id === row.leadId && lead.source === source)));
  const leadRows = leads.map(lead => {
    const received = Date.parse(lead.receivedAt);
    const messages = threads.filter(thread => contactThread(thread, lead)).flatMap(thread => thread.messages)
      .filter(message => Date.parse(message.at) >= received).sort((a, b) => a.at.localeCompare(b.at));
    const successful = message => ['accepted', 'sent', 'delivered'].includes(message.delivery);
    const human = messages.find(message => message.direction === 'agent' && successful(message))?.at;
    const firstHuman = [human, lead.firstResponseAt].filter(Boolean).sort()[0] ?? '';
    const automated = messages.find(message => message.direction === 'sylon' && successful(message))?.at ?? '';
    const reply = firstHuman ? messages.find(message => message.direction === 'incoming' && message.at > firstHuman)?.at ?? '' : '';
    const won = deals.some(deal => deal.leadId === lead.id && deal.outcome === 'Won' && inPeriod(deal.closedAt, period));
    return { id: lead.id, name: lead.name || 'Enquiry', source: lead.source, ownerId: lead.ownerId, receivedAt: lead.receivedAt, firstHuman, automated, reply, won };
  });
  const closed = deals.filter(row => row.outcome === 'Won' && inPeriod(row.closedAt, period));
  const projected = deals.filter(row => row.outcome === 'Open' && inPeriod(row.expectedClose, period));
  const scopedDeals = [...new Map([...closed, ...projected, ...deals.filter(row => inPeriod(row.createdAt, period))].map(row => [row.id, row])).values()];
  const times = leadRows.filter(row => row.firstHuman).map(row => Math.max(0, (Date.parse(row.firstHuman) - Date.parse(row.receivedAt)) / 60000)).sort((a, b) => a - b);
  const midpoint = Math.floor(times.length / 2);
  const median = !times.length ? null : times.length % 2 ? times[midpoint] : (times[midpoint - 1] + times[midpoint]) / 2;
  const sources = [...new Set(leadRows.map(row => row.source))].sort().map(name => {
    const rows = leadRows.filter(row => row.source === name);
    return { name, leads: rows.length, answered: rows.filter(row => row.firstHuman).length, won: rows.filter(row => row.won).length };
  });
  const reportActors = [...new Set(leadRows.map(row => row.ownerId))].map(id => {
    const rows = leadRows.filter(row => row.ownerId === id);
    return { id, leads: rows.length, answered: rows.filter(row => row.firstHuman).length, won: rows.filter(row => row.won).length };
  });
  const goals = state.goals.filter(goal => (actor.manage || goal.ownerId === actor.id) && selectOwner(goal.ownerId)).map(goal => {
    const agent = (row, id = row.ownerId) => !goal.ownerId || id === goal.ownerId;
    const actual = goal.metric === 'won' ? state.deals.filter(row => canReadWork(row, actor) && row.outcome === 'Won' && agent(row, row.closedOwnerId ?? row.ownerId) && inPeriod(row.closedAt, goal)).length
      : goal.metric === 'viewings' ? state.calendar.filter(row => calendarVisible(state, row, actor) && row.kind === 'Viewing' && row.status === 'Completed' && agent(row, row.completedOwnerId || row.ownerId) && inPeriod(row.date, goal)).length
        : visibleLeads.filter(row => agent(row, row.firstResponseOwnerId ?? row.ownerId) && inPeriod(row.firstResponseAt, goal)).length;
    return { ...goal, actual };
  });
  return {
    period, sources, goals, agents: reportActors, leads: leadRows, appointments, deals: scopedDeals.map(row => ({
      ...workView(state, row, actor), daysInStage: Math.max(0, Math.floor((Date.parse(today + 'T23:59:59+02:00') - Date.parse(row.stageAt)) / 86400000))
    })),
    totals: { leads: leads.length, answered: leadRows.filter(row => row.firstHuman).length, median, won: closed.length,
      projected: projected.length, commission: closed.reduce((sum, row) => sum + row.commission, 0),
      projectedValue: projected.reduce((sum, row) => sum + row.value, 0),
      viewings: appointments.filter(row => row.kind === 'Viewing' && row.status === 'Completed').length,
      converted: leadRows.filter(row => row.won).length }
  };
}

export function reportCsv(report) {
  return csvRows([
    ['section', 'name_or_id', 'leads', 'human_response', 'won', 'stage', 'outcome', 'days_in_stage', 'value_cents', 'commission_cents'],
    ...report.sources.map(row => ['source', row.name, row.leads, row.answered, row.won]),
    ...report.agents.map(row => ['agent', row.id || 'Unassigned', row.leads, row.answered, row.won]),
    ...report.deals.map(row => ['deal', row.id, '', '', '', row.stage, row.outcome, row.daysInStage, row.value, row.commission])
  ]);
}

export function leadRecommendations(state, actor, today = localDay()) {
  const outstanding = queue(state, actor, today);
  return state.leads.filter(row => row.kind === 'enquiry' && row.status === 'open' && canSeeLead(row, actor) && !state.leadPriorities[actor.id]?.includes(row.id))
    .flatMap(lead => {
      const due = outstanding.find(task => task.leadId === lead.id && task.due && task.due <= today);
      const manual = state.leadPriorityOverrides[actor.id]?.includes(lead.id) ?? false;
      const reason = manual ? 'Prioritised by you' : lead.escalatedAt ? 'First response is overdue' : due ? 'Linked follow-up is due' : localDay(new Date(lead.receivedAt)) === today ? 'New enquiry today' : '';
      return reason ? [{ id: lead.id, name: lead.name || 'Enquiry', reason, manual, responseDueAt: lead.responseDueAt, taskId: due?.id ?? '',
        rank: lead.escalatedAt ? 0 : manual ? 1 : due ? 2 : 3 }] : [];
    }).sort((a, b) => a.rank - b.rank).slice(0, 6);
}
