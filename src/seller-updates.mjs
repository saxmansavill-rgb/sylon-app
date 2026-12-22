// B2. Viewing feedback, and a ready-made update for the seller. The update is written for the seller: counts and
// choices only, never a buyer's name or number and never an agent's private note. Sylon never sends it.
import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { validDate, localDay } from './overview.mjs';
import { canSeeRecord, contactFlags, featureSettings, findRecord, saveFeatureSettings } from './feature-registry.mjs';
import { can } from './permissions.mjs';
import { calendarVisible, clean } from './work.mjs';
import { mandateFor } from './mandates.mjs';

export const name = 'seller-updates';
export const permissions = {
  //                          principal admin  branch  team    agent   read-only
  'seller-update.view':     'agency    agency branch  own     own     agency',
  'seller-update.edit':     'agency    agency branch  own     own     -',
  'seller-update.settings': 'agency    agency -       -       -       -'
};
export const interests = ['Interested', 'Maybe', 'Not for them'];
export const prices = ['Too high', 'About right', 'Good value'];
const agencyDays = 14;

export function normalize(state) {
  state.viewingFeedback ??= [];
  state.sellerUpdates ??= [];
}

const addDays = (day, count) => new Date(Date.parse(day) + count * 86_400_000).toISOString().slice(0, 10);
const dayFormat = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const formatDay = day => dayFormat.format(new Date(day + 'T00:00:00Z'));

// Days after which the agent is reminded; 0 is off. Off for one person working alone until they choose a number.
export const remindDays = (state, agency) => featureSettings(state, name).days ?? (agency ? agencyDays : 0);

// A viewing is over once it is marked done or its end has passed, and it was not cancelled.
export function finished(event, now = new Date()) {
  if (event.kind !== 'Viewing' || event.status === 'Cancelled') return false;
  if (event.status === 'Completed') return true;
  return Date.parse(event.date + 'T' + event.time + ':00+02:00') + (event.duration ?? 0) * 60_000 <= now.valueOf();
}

export function saveFeedback(state, actor, event, data) {
  const interest = clean(data.interest, 'their interest', 20);
  const price = clean(data.price, 'their view on price', 20);
  if ((interest && !interests.includes(interest)) || (price && !prices.includes(price))) throw new HttpError(400, 'Choose one of the answers.');
  const comment = clean(data.comment, 'a note', 500);
  state.viewingFeedback = state.viewingFeedback.filter(row => row.id !== event.id);
  if (interest || price || comment) {
    state.viewingFeedback.push({ id: event.id, interest, price, comment, at: new Date().toISOString(), by: actor.id });
  }
}

const count = (total, one, many = one + 's') => total + ' ' + (total === 1 ? one : many);
const tally = (values, choices) => choices.map(choice => [choice, values.filter(value => value === choice).length]).filter(([, total]) => total);

// The figures for one listing and period. Every agent's enquiries and viewings count; nothing names anyone.
export function figures(state, listingId, from, to) {
  const inRange = day => day >= from && day <= to;
  const sources = new Map();
  for (const lead of state.leads ?? []) {
    if (lead.listingId !== listingId || lead.kind !== 'enquiry' || !lead.receivedAt || !inRange(localDay(new Date(lead.receivedAt)))) continue;
    // A source label is the agency's own name for where enquiries come from; "Manual enquiry" means nothing to a seller.
    const source = lead.channel === 'manual' && !lead.sourceChosen ? 'Direct' : lead.source || 'Other';
    sources.set(source, (sources.get(source) ?? 0) + 1);
  }
  const feedback = new Map(state.viewingFeedback.map(row => [row.id, row]));
  const viewings = state.calendar.filter(row => row.listingId === listingId && row.kind === 'Viewing' && row.status !== 'Cancelled' &&
    inRange(row.date) && (row.status === 'Completed' || feedback.has(row.id)));
  const answers = viewings.map(row => feedback.get(row.id)).filter(Boolean);
  return { sources: [...sources].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    enquiries: [...sources.values()].reduce((sum, value) => sum + value, 0),
    viewings, interest: tally(answers.map(row => row.interest), interests), price: tally(answers.map(row => row.price), prices) };
}

const interestWords = { Interested: ['was interested', 'were interested'], Maybe: ['is still thinking about it', 'are still thinking about it'],
  'Not for them': ['said it is not for them', 'said it is not for them'] };
const priceWords = { 'Too high': 'too high', 'About right': 'about right', 'Good value': 'good value' };

// The update in plain sentences, around the next step the agent types.
export function composeUpdate(state, listing, { from, to, today = localDay(), sellerName = '', agentName = '' }) {
  const data = figures(state, listing.id, from, to);
  const thisWeek = to === today && from === addDays(today, -6);
  const period = thisWeek ? 'this week' : 'in this period';
  const lines = [data.enquiries
    ? count(data.enquiries, 'new enquiry', 'new enquiries') + ' ' + period + ': ' + data.sources.map(([source, total]) => source + ' (' + total + ')').join(', ') + '.'
    : 'No new enquiries ' + period + '.',
  data.viewings.length ? count(data.viewings.length, 'viewing') + ' ' + period + '.' : 'No viewings ' + period + '.'];
  if (data.interest.length) {
    lines.push('What viewers said: ' + data.interest.map(([choice, total]) => total + ' ' + interestWords[choice][total === 1 ? 0 : 1]).join(', ') + '.');
  }
  if (data.price.length) lines.push('On price: ' + data.price.map(([choice, total]) => total + ' said it is ' + priceWords[choice]).join(', ') + '.');
  const first = sellerName.trim().split(/\s+/)[0];
  return { subject: 'Update on ' + listing.title,
    greeting: (first ? 'Hello ' + first + ',' : 'Hello,') + '\n\nHere is your update on ' + listing.title + ' for ' + formatDay(from) + ' to ' + formatDay(to) + '.',
    body: lines.join('\n'), signoff: 'Kind regards' + (agentName ? ',\n' + agentName : ''), counts: { enquiries: data.enquiries, viewings: data.viewings.length } };
}

const lastUpdate = (state, listingId) => state.sellerUpdates.filter(row => row.id && row.listingId === listingId).at(-1);
const nameOf = (actor, id) => actor.members?.find(row => row.id === id)?.name ?? '';

export async function http({ method, parts, query, actor, snapshot, update, input, reply }) {
  if (parts[0] === 'settings') {
    if (method === 'GET') return reply({ days: remindDays(snapshot(), actor.agency), canEdit: can(actor, 'seller-update.settings') });
    if (method !== 'PUT') return;
    const { days } = await input();
    if (!Number.isInteger(days) || days < 0 || days > 365) throw new HttpError(400, 'Choose a number of days from 0 to 365.');
    await update((state, person) => {
      if (!can(person, 'seller-update.settings')) throw new HttpError(403, 'Only the principal or an admin can change this.');
      saveFeatureSettings(state, name, { days });
    });
    return reply({ days });
  }
  if (parts[0] === 'viewing' && parts[1]) {
    const find = (state, person, action) => {
      const event = state.calendar.find(row => row.id === parts[1]);
      if (!event || !calendarVisible(state, event, person)) throw new HttpError(404, 'Appointment not found.');
      const holders = event.ownerId ? { members: [event.ownerId] } : { open: true };
      if (!can(person, action, holders)) throw new HttpError(403, 'You can view this appointment but not change it.');
      return { event, holders };
    };
    if (method === 'GET') {
      const state = snapshot();
      const { event, holders } = find(state, actor, 'appointment.view');
      const row = state.viewingFeedback.find(entry => entry.id === event.id);
      return reply({ interest: row?.interest ?? '', price: row?.price ?? '', comment: row?.comment ?? '', finished: finished(event),
        listingId: event.listingId ?? '', canEdit: actor.role !== 'read-only' && can(actor, 'appointment.edit', holders) });
    }
    if (method !== 'PUT') return;
    const data = await input();
    await update((state, person) => {
      const { event } = find(state, person, 'appointment.edit');
      if (!finished(event)) throw new HttpError(409, 'Add feedback once the viewing has taken place.');
      saveFeedback(state, person, event, data);
    });
    return reply({ saved: true });
  }
  const [listingId] = parts;
  if (!listingId) return;
  const check = (state, person, action) => {
    const found = findRecord(state, person, 'listing', listingId);
    if (!canSeeRecord(person, found)) throw new HttpError(404, 'Listing not found.');
    if (!can(person, action, found.holders)) throw new HttpError(403, 'Only this listing\'s agents and managers can prepare its seller update.');
    return found;
  };
  const period = (value, state) => {
    const today = localDay();
    const last = lastUpdate(state, listingId);
    const since = last && localDay(new Date(last.at)) < today ? addDays(localDay(new Date(last.at)), 1) : addDays(today, -6);
    const from = value.from || since, to = value.to || today;
    if (!validDate(from) || !validDate(to) || to < from || Date.parse(to) - Date.parse(from) > 366 * 86_400_000) {
      throw new HttpError(400, 'Choose a period of up to a year.');
    }
    return { from, to, today };
  };
  if (method === 'GET') {
    const state = snapshot();
    const found = check(state, actor, 'seller-update.view');
    const range = period({ from: query.get('from'), to: query.get('to') }, state);
    const sellerId = mandateFor(state, listingId)?.sellerId;
    const seller = state.contacts.find(row => row.id === sellerId && !row.archivedAt);
    const agentName = nameOf(actor, actor.id);
    const last = lastUpdate(state, listingId);
    // Private notes are shown to the agent beside the update, never inside it, and only for viewings they can see.
    const notes = figures(state, listingId, range.from, range.to).viewings.filter(row => calendarVisible(state, row, actor))
      .flatMap(row => {
        const comment = state.viewingFeedback.find(entry => entry.id === row.id)?.comment;
        return comment ? [{ date: row.date, comment }] : [];
      });
    return reply({ from: range.from, to: range.to, ...composeUpdate(state, found.record, { ...range, sellerName: seller?.name, agentName }),
      seller: seller ? { id: seller.id, name: seller.name, phone: seller.phones?.[0] ?? '', email: seller.emails?.[0] ?? '',
        flags: contactFlags(state, seller.id) } : null,
      notes, last: last ? { at: last.at, from: last.from, to: last.to, by: nameOf(actor, last.by) || 'You' } : null,
      canSend: actor.role !== 'read-only' && can(actor, 'seller-update.edit', found.holders) });
  }
  if (method !== 'POST') return;
  const data = await input();
  await update((state, person) => {
    check(state, person, 'seller-update.edit');
    const range = period(data, state);
    const now = new Date();
    const last = lastUpdate(state, listingId);
    // Copying and then opening WhatsApp is one update, not two.
    if (last && last.from === range.from && last.to === range.to && now - Date.parse(last.at) < 3_600_000) return false;
    state.sellerUpdates = [...state.sellerUpdates, { id: randomUUID(), listingId, from: range.from, to: range.to, at: now.toISOString(), by: person.id }];
  });
  reply({ saved: true });
}

// Only once an update has been made does Sylon remind about the next one, and only from the day it falls due.
export function reminders(state, today, { agency } = {}) {
  const days = remindDays(state, agency);
  if (!days) return [];
  const latest = new Map(state.sellerUpdates.map(row => [row.listingId, row]));
  return state.listings.flatMap(listing => {
    const last = latest.get(listing.id);
    if (!last || !['Active', 'Under offer'].includes(listing.status)) return [];
    const due = addDays(localDay(new Date(last.at)), days);
    return due > today ? [] : [{ key: listing.id, recordType: 'listing', recordId: listing.id, ownerId: listing.ownerId ?? '', due,
      title: 'Send the seller an update', leadDays: [], action: 'seller-update.view' }];
  });
}

export function recordChanged(state, { recordType, recordId, reason }) {
  if (recordType === 'listing' && reason === 'delete') state.sellerUpdates = state.sellerUpdates.filter(row => row.listingId !== recordId);
}

export const exportData = state => state.viewingFeedback.length || state.sellerUpdates.length
  ? { viewingFeedback: state.viewingFeedback, sellerUpdates: state.sellerUpdates } : undefined;
