import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';

const johannesburg = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' });
export const historyTypes = ['draft_prepared', 'reply_sent', 'reply_delivered', 'reply_failed', 'reply_unconfirmed', 'handoff', 'takeover', 'resolved', 'task_completed', 'deal_won', 'viewing_completed', 'conversation_logged', 'principal_changed'];
// The daily counts per agent (F4): which activity type counts as which kind of work.
const countedWork = { reply_sent: 'messagesSent', conversation_logged: 'notesAndCalls', task_completed: 'tasksDone', viewing_completed: 'viewingsDone' };

export function johannesburgDay(date = new Date()) {
  const { year, month, day } = Object.fromEntries(johannesburg.formatToParts(date).map(({ type, value }) => [type, value]));
  return [year, month, day].join('-');
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

// Who did it (F4): actorKind is 'member' (with actorId, the member's account id), 'sylon' (Sylon's own replies, drafts
// and handoffs) or 'system' (no person or Sylon decision is known). `actor` keeps the older 'agent'/'sylon' label for
// earlier readers; events saved before F4 have only that label and stay as they are.
export function recordActivity(workspace, { type, source, recordId, contact, demo = false, actor, actorId, channel, createdAt = new Date().toISOString() }) {
  const event = { id: randomUUID(), type, source, recordId, contact, demo, createdAt };
  if (actor) event.actor = actor;
  event.actorKind = actor === 'sylon' ? 'sylon' : actorId ? 'member' : 'system';
  if (event.actorKind === 'member') event.actorId = actorId;
  if (channel) event.channel = channel;
  (workspace.activity ??= []).push(event);
  return event;
}

export function historyQuery(workspace, query) {
  const from = query.get('from') || '';
  const to = query.get('to') || '';
  const type = query.get('type') || '';
  const agent = query.get('agent') || '';
  const search = (query.get('search') ?? '').trim().slice(0, 120).toLowerCase();
  const page = Number(query.get('page') || 1);
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
    throw new HttpError(400, 'Choose a valid date range.');
  }
  if (type && !historyTypes.includes(type)) throw new HttpError(400, 'Choose a valid activity type.');
  if (agent && !/^[\w-]{1,80}$/.test(agent)) throw new HttpError(400, 'Choose a valid agent.');
  if (!Number.isSafeInteger(page) || page < 1) throw new HttpError(400, 'Choose a valid page.');
  const rows = (workspace.activity ?? []).filter(event => {
    if (type && event.type !== type) return false;
    if (agent && (agent === 'sylon' ? !bySylon(event) : event.actorId !== agent)) return false;
    if (search && !(event.contact ?? '').toLowerCase().includes(search)) return false;
    const time = new Date(event.createdAt);
    if (Number.isNaN(time.valueOf())) return false;
    const day = johannesburgDay(time);
    return (!from || day >= from) && (!to || day <= to);
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  return { rows, page };
}

function cell(value) {
  const text = String(value ?? '');
  const escaped = /^[\s\u0000-\u001f]*[=+\-@]/.test(text) ? "'" + text : text;
  return '"' + escaped.replaceAll('"', '""') + '"';
}

export function csvRows(rows, delimiter = ',') {
  return rows.map(row => row.map(cell).join(delimiter)).join('\r\n') + '\r\n';
}

export function activityCsv(rows, names = new Map()) {
  return csvRows([
    ['timestamp_utc', 'event', 'source', 'actor', 'conversation_id', 'actor_name'],
    ...rows.map(event => [event.createdAt, event.type, event.source, event.actor ?? (event.type === 'reply_sent' ? 'sylon' : ''), event.recordId, actorName(event, names)])
  ]);
}

const bySylon = event => event.actorKind === 'sylon' || (!event.actorKind && event.actor === 'sylon');

// The name shown for an event's actor. `names` maps member ids to names (from the workspace roster).
export function actorName(event, names) {
  if (bySylon(event)) return 'Sylon';
  if (event.actorId) return names.get(event.actorId) ?? 'Former member';
  if (event.actor === 'agent') return 'Agent';
  return event.actorKind === 'system' ? 'System' : '';
}

// The agents a person can filter the Activity page by: each member, then Sylon.
export function activityAgents(names) {
  return [...[...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)), { id: 'sylon', name: 'Sylon' }];
}

// Daily counts per member between two Johannesburg days (inclusive): messages sent, notes and calls logged, tasks
// done and viewings done, from the activity the person can see. Newest day first, then by name.
export function dailyAgentCounts(events, { from, to, names }) {
  const rows = new Map();
  for (const event of events) {
    const field = countedWork[event.type];
    if (!field || !event.actorId) continue;
    const time = new Date(event.createdAt);
    if (Number.isNaN(time.valueOf())) continue;
    const day = johannesburgDay(time);
    if (day < from || day > to) continue;
    const key = day + '/' + event.actorId;
    if (!rows.has(key)) rows.set(key, { day, actorId: event.actorId, name: names.get(event.actorId) ?? 'Former member', messagesSent: 0, notesAndCalls: 0, tasksDone: 0, viewingsDone: 0 });
    rows.get(key)[field] += 1;
  }
  return [...rows.values()].sort((a, b) => b.day.localeCompare(a.day) || a.name.localeCompare(b.name));
}

// The period the daily counts cover: the Activity page's dates, or the seven days up to today.
export function countPeriod(query, today) {
  const to = query.get('to') || today;
  const from = query.get('from') || shiftDay(to, -6);
  return { from, to };
}

function shiftDay(day, days) {
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
