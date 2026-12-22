// B3. What a buyer or tenant is looking for, and which listings fit. Matches are explained in words, never scored:
// everything fits (strict), or one or two things are close (a near miss). A different area never matches.
import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { byId } from './record-index.mjs';
import { canSeeRecord, contactFlags, findRecord } from './feature-registry.mjs';
import { can, holdersOf } from './permissions.mjs';
import { clean } from './work.mjs';
import { canSeeLead } from './lead-routing.mjs';
import { mandateFor } from './mandates.mjs';

export const name = 'matching';
export const notificationTypes = [{ id: 'buyerMatch', label: 'Buyers who match a listing' }];
const shown = 50;
// Without being told, a listing priced below this is taken to be a monthly rent.
const rentBelow = 100_000;
const maxSearches = 10;

export function normalize(state) {
  state.buyerSearches ??= [];
  state.listingOffers ??= [];
}

// "Sea Point", "sea point" and "Seapoint" are one place. Nothing looser: different names never match.
export const areaKey = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]/gu, '');
// A city or province typed after a suburb without a comma. Only these are split off, so "Sea Point" never becomes
// "Point", and suburbs that merely share words stay apart.
const placeAfter = /^(.*?\S)\s+(cape town|johannesburg|joburg|jhb|pretoria|tshwane|durban|ethekwini|gqeberha|port elizabeth|east london|bloemfontein|pietermaritzburg|polokwane|mbombela|nelspruit|kimberley|sandton|randburg|roodepoort|centurion|midrand|stellenbosch|western cape|eastern cape|northern cape|gauteng|kwazulu[\s-]?natal|free state|limpopo|mpumalanga|north west)$/i;
// A postcode or the country typed at the end says nothing about which suburb it is.
const endNoise = /[\s,]+(\d{4}|south africa)$/i;
// [what was typed, the suburb, the place after it...]: "Sea Point Cape Town Western Cape 8005" is still Sea Point.
function placeParts(part) {
  let suburb = String(part).trim();
  while (endNoise.test(suburb)) suburb = suburb.replace(endNoise, '');
  const after = [];
  for (let split; (split = placeAfter.exec(suburb));) {
    suburb = split[1].replace(/,$/, '');
    after.push(split[2]);
  }
  return [suburb, ...after];
}
// A listing's area may be "Sea Point, Cape Town" or "Sea Point Cape Town": the suburb and the city each count.
const listingKeys = area => new Set([String(area ?? ''), ...String(area ?? '').split(',').flatMap(part => [part, ...placeParts(part)])].map(areaKey).filter(Boolean));
// What a buyer asked for counts as typed, or as the suburb alone when the city was typed after it.
const wantedCache = new Map();
function wanted(keys, area) {
  let both = wantedCache.get(area);
  if (!both) {
    if (wantedCache.size >= 10_000) wantedCache.clear();
    wantedCache.set(area, both = [areaKey(area), areaKey(placeParts(area)[0])]);
  }
  return keys.has(both[0]) || keys.has(both[1]);
}

export function offerOf(state, listing) {
  const chosen = byId(state.listingOffers).get(listing.id)?.offer;
  if (chosen) return chosen;
  return mandateFor(state, listing.id)?.type === 'Rental' || (listing.price > 0 && listing.price < rentBelow) ? 'rent' : 'buy';
}

const rand = cents => 'R' + String(Math.round(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const words = ['no', 'one', 'two', 'three', 'four'];

// Null when it does not fit; otherwise { near, reasons } with what fits first and what misses after.
export function matchSearch(search, listing, offer, keys = listingKeys(listing.area)) {
  if (search.deal !== offer) return null;
  if (search.areas.length && !search.areas.some(area => wanted(keys, area))) return null;
  const good = [], missed = [];
  const price = listing.price * 100;
  if (search.priceMinCents !== null || search.priceMaxCents !== null) {
    if (!listing.price) missed.push('no price on the listing');
    else if (search.priceMaxCents !== null && price > search.priceMaxCents) {
      if (price > search.priceMaxCents * 1.1) return null;
      missed.push(rand(price - search.priceMaxCents) + ' over budget');
    } else if (search.priceMinCents !== null && price < search.priceMinCents) {
      if (price < search.priceMinCents * 0.9) return null;
      missed.push(rand(search.priceMinCents - price) + ' below their price range');
    } else good.push('within budget');
  }
  if (search.areas.length) good.push('right area');
  for (const [wanted, has, one, many] of [[search.bedrooms, listing.bedrooms, 'bedroom', 'bedrooms'], [search.bathrooms, listing.bathrooms, 'bathroom', 'bathrooms']]) {
    if (!wanted) continue;
    if (has === null || has === undefined) missed.push(many + ' not recorded on the listing');
    else if (has >= wanted) good.push('enough ' + many);
    else {
      const short = wanted - has;
      if (short > 1) return null;
      missed.push(short === 1 ? 'one ' + one + ' short' : 'half a ' + one + ' short');
    }
  }
  if (missed.length > 2) return null;
  return { near: missed.length > 0, reasons: [...good, ...missed] };
}

const misses = match => match.near ? match.reasons.length : 0;
const better = (a, b) => !b || (!a.near && b.near) || (a.near === b.near && misses(a) < misses(b));
const open = contact => Boolean(contact) && !contact.archivedAt && !contact.mergedInto;

// Contact id -> their best match with this listing, from active searches.
export function buyersFor(state, listing) {
  const offer = offerOf(state, listing);
  const keys = listingKeys(listing.area);
  const contacts = byId(state.contacts);
  const found = new Map();
  for (const search of state.buyerSearches) {
    if (search.paused) continue;
    const match = matchSearch(search, listing, offer, keys);
    if (!match || !open(contacts.get(search.contactId))) continue;
    if (better(match, found.get(search.contactId))) found.set(search.contactId, match);
  }
  return found;
}

// The Active listings that fit any of these searches, strict first.
export function listingsFor(state, searches) {
  const active = searches.filter(row => !row.paused);
  const found = [];
  if (!active.length) return found;
  for (const listing of state.listings) {
    if (listing.status !== 'Active') continue;
    const offer = offerOf(state, listing);
    const keys = listingKeys(listing.area);
    let best;
    for (const search of active) {
      const match = matchSearch(search, listing, offer, keys);
      if (match && better(match, best)) best = match;
    }
    if (best) found.push({ listing, ...best });
  }
  return found.sort((a, b) => a.near - b.near || misses(a) - misses(b) || a.listing.price - b.listing.price || a.listing.title.localeCompare(b.listing.title));
}

const number = (value, label, max, step = 1) => {
  if (value === null || value === undefined || value === '' || value === 0) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max || !Number.isInteger(value / step)) {
    throw new HttpError(400, 'Enter a valid ' + label + '.');
  }
  return value;
};

export function searchFrom(data, previous, contactId, actor) {
  const deal = data.deal ?? previous?.deal ?? 'buy';
  if (!['buy', 'rent'].includes(deal)) throw new HttpError(400, 'Choose buy or rent.');
  const areas = data.areas ?? previous?.areas ?? [];
  if (!Array.isArray(areas) || areas.length > 20) throw new HttpError(400, 'List up to 20 areas.');
  const row = { id: previous?.id ?? randomUUID(), contactId, deal,
    priceMinCents: number(data.priceMinCents, 'lowest price', 100_000_000_000_000), priceMaxCents: number(data.priceMaxCents, 'highest price', 100_000_000_000_000),
    areas: [...new Set(areas.map(area => clean(area, 'an area', 120)).filter(area => areaKey(area)))],
    bedrooms: number(data.bedrooms, 'number of bedrooms', 100), bathrooms: number(data.bathrooms, 'number of bathrooms', 100, 0.5),
    note: clean(data.note, 'a note', 500), paused: data.paused === true,
    createdAt: previous?.createdAt ?? new Date().toISOString(), updatedAt: new Date().toISOString(), by: actor.id };
  if (row.priceMinCents !== null && row.priceMaxCents !== null && row.priceMinCents > row.priceMaxCents) {
    throw new HttpError(400, 'The lowest price is above the highest price.');
  }
  if (row.priceMinCents === null && row.priceMaxCents === null && !row.areas.length && !row.bedrooms && !row.bathrooms) {
    throw new HttpError(400, 'Add a price, an area or a number of rooms.');
  }
  return row;
}

// A starting point from what Sylon already holds: their enquiries and contact fields. Nothing is saved until they say so.
// Only from enquiries this person may open: a colleague's say what their client can spend.
export function suggestion(state, contact, actor) {
  const listings = byId(state.listings);
  const enquired = (state.leads ?? []).filter(row => row.contactId === contact.id && row.listingId && canSeeLead(row, actor)).map(row => listings.get(row.listingId)).filter(Boolean);
  const custom = pattern => contact.customFields?.find(row => pattern.test(row.name))?.value;
  const amount = value => {
    const figure = Number(String(value ?? '').replace(/[^\d.]/g, ''));
    return Number.isFinite(figure) && figure > 0 ? Math.round(figure * (/\bm|million/i.test(String(value)) ? 1_000_000 : 1)) * 100 : null;
  };
  const areas = custom(/area|suburb/i) ? String(custom(/area|suburb/i)).split(',').map(value => value.trim()).filter(Boolean)
    : [...new Set(enquired.map(row => row.area.split(',')[0].trim()))];
  const top = Math.max(0, ...enquired.map(row => row.price));
  const beds = Number(custom(/bed/i)) || Math.min(...enquired.map(row => row.bedrooms).filter(Boolean));
  const draft = { deal: contact.kind === 'Tenant' || (enquired.length && enquired.every(row => offerOf(state, row) === 'rent')) ? 'rent' : 'buy',
    priceMinCents: null, priceMaxCents: amount(custom(/budget|price/i)) ?? (top ? top * 100 : null), areas,
    bedrooms: Number.isFinite(beds) && beds > 0 ? beds : null, bathrooms: null, note: '' };
  if (!draft.areas.length && !draft.priceMaxCents && !draft.bedrooms) return null;
  const from = [...(enquired.length ? ['their enquiries'] : []), ...(custom(/area|suburb|budget|price|bed/i) ? ['their contact fields'] : [])];
  return { ...draft, from: from.join(' and ') };
}

const listingRow = ({ listing, near, reasons }) => ({ listingId: listing.id, title: listing.title, area: listing.area, price: listing.price,
  status: listing.status, near, reasons });

export async function http({ method, parts, actor, snapshot, update, input, reply }) {
  const [kind, id, searchId] = parts;
  if (kind === 'contact' && id) {
    const check = (state, person, action) => {
      const found = findRecord(state, person, 'contact', id);
      if (!canSeeRecord(person, found)) throw new HttpError(404, 'Contact not found.');
      if (action && !can(person, action, found.holders)) throw new HttpError(403, 'Only this contact\'s agent and managers can change what they are looking for.');
      return found;
    };
    if (method === 'GET') {
      const state = snapshot();
      const found = check(state, actor);
      const searches = state.buyerSearches.filter(row => row.contactId === id);
      const matches = open(found.record) ? listingsFor(state, searches)
        .filter(row => canSeeRecord(actor, findRecord(state, actor, 'listing', row.listing.id))) : [];
      return reply({ searches, suggestion: searches.length ? null : suggestion(state, found.record, actor),
        matches: matches.slice(0, shown).map(listingRow), total: matches.length,
        canEdit: actor.role !== 'read-only' && open(found.record) && can(actor, 'contact.edit', found.holders) });
    }
    if (method === 'DELETE' && searchId) {
      await update((state, person) => {
        check(state, person, 'contact.edit');
        state.buyerSearches = state.buyerSearches.filter(row => !(row.id === searchId && row.contactId === id));
      });
      return reply({ removed: true });
    }
    if (method !== 'PUT' && method !== 'POST') return;
    const data = await input();
    let saved;
    await update((state, person) => {
      check(state, person, 'contact.edit');
      const previous = method === 'PUT' ? state.buyerSearches.find(row => row.id === searchId && row.contactId === id) : null;
      if (method === 'PUT' && !previous) throw new HttpError(404, 'That search was removed. Reload and try again.');
      if (!previous && state.buyerSearches.filter(row => row.contactId === id).length >= maxSearches) {
        throw new HttpError(409, 'Remove a search before adding another.');
      }
      saved = searchFrom(data, previous, id, person);
      state.buyerSearches = previous ? state.buyerSearches.map(row => row === previous ? saved : row) : [...state.buyerSearches, saved];
    });
    return reply({ search: saved }, method === 'POST' ? 201 : 200);
  }
  if (kind !== 'listing' || !id) return;
  const check = (state, person) => {
    const found = findRecord(state, person, 'listing', id);
    if (!canSeeRecord(person, found)) throw new HttpError(404, 'Listing not found.');
    return found;
  };
  if (method === 'GET') {
    const state = snapshot();
    const listing = check(state, actor).record;
    const contacts = byId(state.contacts);
    const members = new Map((actor.members ?? []).map(row => [row.id, row.name]));
    const rows = [...buyersFor(state, listing)]
      .filter(([contactId]) => can(actor, 'contact.view', holdersOf.contact(contacts.get(contactId))))
      .map(([contactId, match]) => ({ contactId, contact: contacts.get(contactId), ...match }))
      .sort((a, b) => a.near - b.near || misses(a) - misses(b) || a.contact.name.localeCompare(b.contact.name));
    return reply({ offer: offerOf(state, listing), total: rows.length, near: rows.filter(row => row.near).length,
      canEdit: actor.role !== 'read-only' && can(actor, 'listing.edit', holdersOf.listing(listing, actor)),
      rows: rows.slice(0, shown).map(({ contactId, contact, near, reasons }) => ({ contactId, name: contact.name, near, reasons,
        agent: actor.agency ? members.get(contact.ownerId) ?? '' : '', flags: contactFlags(state, contactId) })) });
  }
  if (method !== 'PUT') return;
  const { offer } = await input();
  if (!['buy', 'rent'].includes(offer)) throw new HttpError(400, 'Choose for sale or to let.');
  await update((state, person) => {
    const found = check(state, person);
    if (!can(person, 'listing.edit', found.holders)) throw new HttpError(403, 'Only this listing\'s agents and managers can change it.');
    state.listingOffers = [...state.listingOffers.filter(row => row.id !== id), { id, offer }];
  });
  reply({ offer });
}

// A listing that goes Active, or gets cheaper while Active: tell each agent holding matching buyers, once.
export function events(previous, next, roster) {
  if (previous.listings === next.listings || !next.buyerSearches?.length) return [];
  const before = byId(previous.listings);
  const contacts = byId(next.contacts);
  const members = new Set(roster.members.map(row => row.id));
  const rows = [];
  // An import adds many at once: announcing each would bury everything else, so their matches wait on the listing.
  const imported = next.listings.length - before.size > 10;
  for (const listing of next.listings) {
    const old = before.get(listing.id);
    if (old === listing || listing.status !== 'Active' || (imported && !old)) continue;
    const cheaper = old?.status === 'Active' && listing.price < old.price;
    if (old?.status === 'Active' && !cheaper) continue;
    const agents = new Map();
    for (const [contactId, match] of buyersFor(next, listing)) {
      const owner = contacts.get(contactId).ownerId;
      if (!match.near && members.has(owner)) agents.set(owner, (agents.get(owner) ?? 0) + 1);
    }
    for (const [memberId, total] of agents) {
      rows.push({ memberId, type: 'buyerMatch', key: listing.id + ':' + listing.price + ':' + memberId,
        title: (total === 1 ? '1 of your buyers matches' : total + ' of your buyers match') + (cheaper ? ' a price drop' : ' a listing'),
        body: listing.title + ', ' + listing.area, page: 'listings', recordId: listing.id });
    }
  }
  return rows;
}

export function recordChanged(state, { recordType, recordId, reason, into }) {
  if (recordType === 'listing' && reason === 'delete') state.listingOffers = state.listingOffers.filter(row => row.id !== recordId);
  if (recordType !== 'contact') return;
  if (reason === 'delete') state.buyerSearches = state.buyerSearches.filter(row => row.contactId !== recordId);
  if (reason === 'merge') state.buyerSearches = state.buyerSearches.map(row => row.contactId === recordId ? { ...row, contactId: into } : row);
}

export const exportData = (state, actor) => {
  const contacts = byId(state.contacts);
  const rows = state.buyerSearches.filter(row => contacts.get(row.contactId) && can(actor, 'contact.view', holdersOf.contact(contacts.get(row.contactId))));
  return rows.length ? rows : undefined;
};
