// B1. Mandates and disclosure forms on a listing: a record of who signed what and when the mandate runs out.
// Record keeping only: a missing form is pointed out, never enforced.
import { HttpError } from './listing-details.mjs';
import { validDate, localDay } from './overview.mjs';
import { attachmentsFor } from './attachments.mjs';
import { canSeeRecord, daysUntil, findRecord } from './feature-registry.mjs';
import { can, holdersOf, principalOf } from './permissions.mjs';
import { pageOf, pageSizes } from './paging.mjs';
import { clean } from './work.mjs';

export const name = 'mandates';
export const mandateTypes = ['Sole', 'Open', 'Dual or joint', 'Rental'];
export const permissions = {
  //                principal admin  branch  team    agent   read-only
  'mandate.view': 'agency    agency branch  own     own     agency',
  'mandate.edit': 'agency    agency branch  own     own     -',
  'mandate.list': 'agency    agency branch  -       -       agency'
};
export const attachments = {
  mandate: { records: ['listing'], view: 'mandate.view', edit: 'mandate.edit' },
  disclosure: { records: ['listing'], view: 'mandate.view', edit: 'mandate.edit' }
};
export const expiryLeadDays = [30, 14, 3];
const onMarket = ['Active', 'Under offer'];

export function normalize(state) { state.mandates ??= []; }

export const mandateFor = (state, listingId) => state.mandates.find(row => row.id === listingId);

// What is not on record yet, in the words the warning and the list use.
export function missingFor(state, listingId) {
  const row = mandateFor(state, listingId);
  const has = purpose => attachmentsFor(state, 'listing', listingId, purpose).length > 0;
  return [...(row?.signed || has('mandate') ? [] : ['a signed mandate']),
    ...(row?.disclosureSigned || has('disclosure') ? [] : ['a signed disclosure form'])];
}

const day = (value, label) => {
  if (!value) return '';
  if (!validDate(value) || value < '2000-01-01' || value > '2099-12-31') throw new HttpError(400, 'Choose a valid ' + label + '.');
  return value;
};
const whole = (value, label, max) => {
  if (value === null || value === undefined || value === '') return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new HttpError(400, 'Enter a valid ' + label + '.');
  return value;
};

export function saveMandate(state, actor, listingId, data) {
  const previous = mandateFor(state, listingId);
  const sellerId = data.sellerId ?? previous?.sellerId ?? '';
  if (sellerId && sellerId !== previous?.sellerId && !state.contacts.some(row => row.id === sellerId && !row.archivedAt)) {
    throw new HttpError(400, 'Choose the seller from your contacts.');
  }
  const type = clean(data.type, 'a mandate type', 20);
  if (type && !mandateTypes.includes(type)) throw new HttpError(400, 'Choose a mandate type.');
  const commissionBps = data.commissionPercent === null || data.commissionPercent === undefined || data.commissionPercent === '' ? null
    : ['number', 'string'].includes(typeof data.commissionPercent) ? Math.round(Number(data.commissionPercent) * 100) : NaN;
  if (commissionBps !== null && !(commissionBps >= 0 && commissionBps <= 10000)) throw new HttpError(400, 'Enter a commission from 0 to 100 percent.');
  const commissionCents = whole(data.commissionCents, 'commission amount', 100_000_000_000_00);
  if (commissionBps !== null && commissionCents !== null) throw new HttpError(400, 'Enter the commission as a percentage or an amount, not both.');
  const row = { id: listingId, sellerId: typeof sellerId === 'string' ? sellerId : '', type,
    signed: day(data.signed, 'signed date'), start: day(data.start, 'start date'), expiry: day(data.expiry, 'expiry date'),
    disclosureSigned: day(data.disclosureSigned, 'disclosure date'),
    commissionPercent: commissionBps === null ? null : commissionBps / 100, commissionCents,
    carriedOn: previous?.carriedOn ?? [], updatedAt: new Date().toISOString(), updatedBy: actor.id };
  if (row.expiry && row.start && row.expiry < row.start) throw new HttpError(400, 'The expiry date is before the start date.');
  state.mandates = [...state.mandates.filter(entry => entry.id !== listingId), row];
  return row;
}

// Someone set the listing Active without the paperwork and chose to carry on: keep a record of it.
export function recordCarryOn(state, actor, listingId) {
  const missing = missingFor(state, listingId);
  if (!missing.length) return false;
  const previous = mandateFor(state, listingId) ?? { id: listingId, sellerId: '', type: '', signed: '', start: '', expiry: '',
    disclosureSigned: '', commissionPercent: null, commissionCents: null, carriedOn: [] };
  const entry = { at: new Date().toISOString(), by: actor.id, missing };
  state.mandates = [...state.mandates.filter(row => row.id !== listingId), { ...previous, carriedOn: [...previous.carriedOn, entry].slice(-20) }];
  return true;
}

const nameOf = (actor, id) => actor.members?.find(row => row.id === id)?.name ?? (id === actor.id ? 'You' : 'A former member');

// The managers' list: expiring within 30 days, already expired, and on the market without a signed form.
export function mandateList(state, actor, today = localDay()) {
  const result = { expiring: [], expired: [], missing: [] };
  for (const listing of state.listings) {
    if (listing.status === 'Sold' || !can(actor, 'mandate.view', holdersOf.listing(listing, actor))) continue;
    const row = mandateFor(state, listing.id);
    const item = { listingId: listing.id, title: listing.title, area: listing.area, status: listing.status, type: row?.type ?? '',
      expiry: row?.expiry ?? '', agent: actor.agency ? nameOf(actor, listing.ownerId || principalOf(actor)) : '' };
    if (item.expiry) {
      const days = daysUntil(today, item.expiry);
      if (days < 0) result.expired.push(item);
      else if (days <= 30) result.expiring.push(item);
    }
    if (onMarket.includes(listing.status)) {
      const missing = missingFor(state, listing.id);
      if (missing.length) result.missing.push({ ...item, missing });
    }
  }
  for (const key of ['expiring', 'expired']) result[key].sort((a, b) => a.expiry.localeCompare(b.expiry));
  result.missing.sort((a, b) => a.title.localeCompare(b.title));
  return result;
}

// Each of the three lists is sent a page at a time, with its total. The query says how many rows of each to send.
function pagedList(list, query) {
  const totals = {}, rows = {};
  for (const [key, all] of Object.entries(list)) {
    const page = pageOf(all, new URLSearchParams({ limit: query?.get(key) ?? '' }), pageSizes.listings);
    rows[key] = page.rows;
    totals[key] = page.total;
  }
  return { ...rows, totals, pageSize: pageSizes.listings };
}

export async function http({ method, parts, query, actor, snapshot, update, input, reply }) {
  if (method === 'GET' && !parts.length) {
    if (!can(actor, 'mandate.list')) throw new HttpError(403, 'The mandates list is for managers.');
    return reply(pagedList(mandateList(snapshot(), actor), query));
  }
  const [listingId, step] = parts;
  if (!listingId) return;
  const check = (state, person, action) => {
    const found = findRecord(state, person, 'listing', listingId);
    if (!canSeeRecord(person, found)) throw new HttpError(404, 'Listing not found.');
    if (!can(person, action, found.holders)) throw new HttpError(403, 'Only this listing\'s agents and managers can see its mandate.');
    return found;
  };
  if (method === 'GET' && !step) {
    const state = snapshot();
    const found = check(state, actor, 'mandate.view');
    const row = mandateFor(state, listingId) ?? null;
    const seller = row?.sellerId ? state.contacts.find(entry => entry.id === row.sellerId) : null;
    return reply({ mandate: row && { ...row, carriedOn: row.carriedOn.map(entry => ({ ...entry, byName: nameOf(actor, entry.by) })) },
      sellerName: seller?.name ?? '', missing: missingFor(state, listingId),
      canEdit: actor.role !== 'read-only' && can(actor, 'mandate.edit', found.holders) });
  }
  if (method === 'PUT' && !step) {
    const data = await input();
    await update((state, person) => { check(state, person, 'mandate.edit'); saveMandate(state, person, listingId, data); });
    return reply({ saved: true });
  }
  if (method === 'POST' && step === 'carried') {
    await update((state, person) => { check(state, person, 'mandate.edit'); return recordCarryOn(state, person, listingId) ? undefined : false; });
    return reply({ saved: true });
  }
}

export function reminders(state) {
  const listings = new Map(state.listings.map(row => [row.id, row]));
  return state.mandates.flatMap(row => {
    const listing = listings.get(row.id);
    if (!row.expiry || !listing || listing.status === 'Sold') return [];
    return [{ key: row.id, recordType: 'listing', recordId: row.id, ownerId: listing.ownerId ?? '', due: row.expiry,
      title: (row.type ? row.type + ' mandate' : 'Mandate') + ' expires', leadDays: expiryLeadDays, action: 'mandate.view' }];
  });
}

export function recordChanged(state, { recordType, recordId, reason, into }) {
  if (recordType === 'listing' && reason === 'delete') state.mandates = state.mandates.filter(row => row.id !== recordId);
  if (recordType === 'contact' && (reason === 'merge' || reason === 'delete')) {
    state.mandates = state.mandates.map(row => row.sellerId === recordId ? { ...row, sellerId: reason === 'merge' ? into : '' } : row);
  }
}

export function exportData(state, actor) {
  const rows = state.mandates.filter(row => {
    const listing = state.listings.find(entry => entry.id === row.id);
    return listing && can(actor, 'mandate.view', holdersOf.listing(listing, actor));
  });
  return rows.length ? rows : undefined;
}
