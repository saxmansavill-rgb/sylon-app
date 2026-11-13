import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';

const johannesburg = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' });
export const historyTypes = ['draft_prepared', 'reply_sent', 'reply_delivered', 'reply_failed', 'reply_unconfirmed', 'handoff', 'takeover', 'resolved', 'task_completed', 'deal_won', 'viewing_completed'];

export function johannesburgDay(date = new Date()) {
  const { year, month, day } = Object.fromEntries(johannesburg.formatToParts(date).map(({ type, value }) => [type, value]));
  return [year, month, day].join('-');
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function recordActivity(workspace, { type, source, recordId, contact, demo = false, actor, createdAt = new Date().toISOString() }) {
  const event = { id: randomUUID(), type, source, recordId, contact, demo, createdAt };
  if (actor) event.actor = actor;
  (workspace.activity ??= []).push(event);
  return event;
}

export function historyQuery(workspace, query) {
  const from = query.get('from') || '';
  const to = query.get('to') || '';
  const type = query.get('type') || '';
  const search = (query.get('search') ?? '').trim().slice(0, 120).toLowerCase();
  const page = Number(query.get('page') || 1);
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
    throw new HttpError(400, 'Choose a valid date range.');
  }
  if (type && !historyTypes.includes(type)) throw new HttpError(400, 'Choose a valid activity type.');
  if (!Number.isSafeInteger(page) || page < 1) throw new HttpError(400, 'Choose a valid page.');
  const rows = (workspace.activity ?? []).filter(event => {
    if (type && event.type !== type) return false;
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

export function csvRows(rows) {
  return rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function activityCsv(rows) {
  return csvRows([
    ['timestamp_utc', 'event', 'source', 'actor', 'conversation_id'],
    ...rows.map(event => [event.createdAt, event.type, event.source, event.actor ?? (event.type === 'reply_sent' ? 'sylon' : ''), event.recordId])
  ]);
}
