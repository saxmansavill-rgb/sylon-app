import { HttpError } from './listing-details.mjs';

// Long lists are sent a page at a time. A list request may give `offset` (rows to skip) and `limit` (rows to
// send, at most ten pages, so a page that has shown more can refresh what it shows). The reply carries the
// total, so the page can offer "Show more".
export const pageSizes = Object.freeze({
  listings: 100, leads: 100, tasks: 150, deals: 200, chat: 100, followUp: 150, conversations: 100, reportRows: 100, calendar: 2000
});

function whole(query, name, fallback) {
  const raw = query?.get?.(name);
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new HttpError(400, 'Choose a valid page.');
  return value;
}

export function pageOf(rows, query, size) {
  const offset = whole(query, 'offset', 0);
  const limit = Math.min(Math.max(whole(query, 'limit', size), 1), size * 10);
  return { rows: rows.slice(offset, offset + limit), total: rows.length, offset, pageSize: size };
}
