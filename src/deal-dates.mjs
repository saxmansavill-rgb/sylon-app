// Deal deadlines: dated items on a deal, some of them conditions of the offer. A record of dates and reminders;
// nothing here says what the law or a contract requires, and nothing is added without a tap.
import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { validDate, localDay } from './overview.mjs';
import { clean } from './work.mjs';
import { canSeeRecord, featureSettings, findRecord, saveFeatureSettings } from './feature-registry.mjs';
import { can } from './permissions.mjs';

export const name = 'deal-dates';
const maxItems = 40, maxSet = 20;
const item = (kind, condition = false) => ({ kind, condition });
export const defaultSets = {
  sale: [item('Deposit', true), item('Bond approval', true), item('Compliance certificates'), item('Rates clearance'), item('Transfer')],
  rental: [item('Application'), item('Lease signed'), item('Deposit'), item('Move-in inspection')]
};
const setFor = deal => deal.pipelineId === 'rentals' ? 'rental' : 'sale';
export const dateSets = state => ({ ...defaultSets, ...featureSettings(state, name).sets });

export function normalize(state) { state.dealDates ??= []; }

function date(value, label) {
  const text = clean(value, label, 10);
  if (text && (!validDate(text) || text < '2000-01-01' || text > '2099-12-31')) throw new HttpError(400, 'Choose a valid ' + label + '.');
  return text;
}

function readItem(data, previous) {
  return {
    kind: clean(data.kind ?? previous?.kind, 'what the date is for', 60, true),
    due: date(data.due ?? previous?.due, 'due date'),
    doneOn: date(data.doneOn ?? previous?.doneOn, 'done date'),
    note: clean(data.note ?? previous?.note, 'a note', 500),
    condition: (data.condition ?? previous?.condition) === true
  };
}

// By due date. Dates with none (or the same one) keep the order of the usual sets, not the alphabet.
function itemsFor(state, dealId) {
  const usual = Object.values(dateSets(state)).flat().map(row => row.kind.toLowerCase());
  const place = row => { const index = usual.indexOf(row.kind.toLowerCase()); return index < 0 ? usual.length : index; };
  return state.dealDates.filter(row => row.dealId === dealId)
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || place(a) - place(b) || a.kind.localeCompare(b.kind));
}
export const openConditions = (state, dealId) => state.dealDates.filter(row => row.dealId === dealId && row.condition && !row.doneOn).length;
const live = deal => !['Lost', 'Archived'].includes(deal.outcome);

function dealOf(state, actor, dealId, edit) {
  const found = findRecord(state, actor, 'deal', dealId);
  if (!canSeeRecord(actor, found)) throw new HttpError(404, 'Deal not found.');
  const canEdit = can(actor, 'deal.edit', found.holders);
  if (edit && !canEdit) throw new HttpError(403, 'You can view this deal but not change it.');
  return { deal: found.record, canEdit };
}

function view(state, actor, dealId) {
  const { deal, canEdit } = dealOf(state, actor, dealId);
  const items = itemsFor(state, dealId);
  const used = new Set(items.map(row => row.kind.toLowerCase()));
  return {
    canEdit, set: setFor(deal), today: localDay(), openConditions: openConditions(state, dealId),
    items: items.map(({ id, kind, due, doneOn, note, condition }) => ({ id, kind, due, doneOn, note, condition })),
    suggestions: dateSets(state)[setFor(deal)].filter(row => !used.has(row.kind.toLowerCase()))
  };
}

function saveSets(state, actor, data) {
  if (!can(actor, 'work.settings')) throw new HttpError(403, 'Agency management access required.');
  const sets = {};
  for (const key of ['sale', 'rental']) {
    const rows = data.sets?.[key];
    if (!Array.isArray(rows) || rows.length > maxSet) throw new HttpError(400, 'Choose up to ' + maxSet + ' dates for each kind of deal.');
    sets[key] = rows.map(row => item(clean(row?.kind, 'what the date is for', 60, true), row?.condition === true));
    if (new Set(sets[key].map(row => row.kind.toLowerCase())).size !== rows.length) throw new HttpError(400, 'Use a different name for each date.');
  }
  saveFeatureSettings(state, name, { sets });
}

export async function http({ method, parts, actor, snapshot, update, input, reply }) {
  const [section, dealId, itemId] = parts;
  if (section === 'settings' && !dealId) {
    const current = () => ({ sets: dateSets(snapshot()), canEdit: can(actor, 'work.settings') });
    if (method === 'GET') return reply(current());
    if (method !== 'PUT') return;
    const data = await input();
    await update((state, person) => saveSets(state, person, data));
    return reply(current());
  }
  if (section !== 'deal' || !dealId) return;
  if (method === 'GET') return reply(view(snapshot(), actor, dealId));
  if (!['POST', 'PUT', 'DELETE'].includes(method)) return;
  const data = method === 'DELETE' ? {} : await input();
  await update((state, person) => {
    dealOf(state, person, dealId, true);
    if (method === 'POST' && !itemId) {
      const rows = data.items;
      if (!Array.isArray(rows) || !rows.length || rows.length > maxSet) throw new HttpError(400, 'Choose a date to add.');
      if (state.dealDates.filter(row => row.dealId === dealId).length + rows.length > maxItems) {
        throw new HttpError(409, 'A deal holds up to ' + maxItems + ' dates.');
      }
      for (const entry of rows) state.dealDates.push({ id: randomUUID(), dealId, ...readItem(entry ?? {}), addedBy: person.id, addedAt: new Date().toISOString() });
      return;
    }
    const row = state.dealDates.find(entry => entry.id === itemId && entry.dealId === dealId);
    if (!row) throw new HttpError(404, 'That date is no longer on the deal.');
    if (method === 'DELETE') state.dealDates = state.dealDates.filter(entry => entry !== row);
    else if (method === 'PUT') Object.assign(row, readItem(data, row));
  });
  reply(view(snapshot(), actor, dealId), method === 'POST' ? 201 : 200);
}

export function reminders(state) {
  const deals = new Map(state.deals.map(deal => [deal.id, deal]));
  return state.dealDates.filter(row => row.due && !row.doneOn && deals.has(row.dealId) && live(deals.get(row.dealId)))
    .map(row => ({ key: row.id, recordType: 'deal', recordId: row.dealId, ownerId: deals.get(row.dealId).ownerId,
      due: row.due, title: row.kind + ' due', leadDays: [7, 2] }));
}

const shortDay = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export function recordNotes(state, recordType, deal) {
  if (recordType !== 'deal' || !live(deal)) return [];
  const next = itemsFor(state, deal.id).find(row => row.due && !row.doneOn);
  const open = openConditions(state, deal.id);
  return [
    ...(next ? [(next.due < localDay() ? 'Overdue: ' : 'Next: ') + next.kind + ' ' + shortDay.format(new Date(next.due + 'T00:00:00Z'))] : []),
    ...(open ? [open === 1 ? '1 condition open' : open + ' conditions open'] : [])
  ];
}

export function recordChanged(state, { recordType, recordId, reason }) {
  if (recordType === 'deal' && reason === 'delete') state.dealDates = state.dealDates.filter(row => row.dealId !== recordId);
}

export const exportData = (state, actor) => ({ dates: state.dealDates.filter(row => canSeeRecord(actor, findRecord(state, actor, 'deal', row.dealId))) });
