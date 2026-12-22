// A made-up feature used only by the tests: dated notes on records, two kinds of attachment and every optional hook.
import { HttpError } from '../src/listing-details.mjs';
import { canSeeRecord, findRecord } from '../src/feature-registry.mjs';
import { can, holdersOf } from '../src/permissions.mjs';
import { validDate } from '../src/overview.mjs';

export const name = 'example';
export const permissions = {
  //              principal admin  branch  team   agent  read-only
  'example.view': 'agency    agency branch  own    own    agency',
  'example.edit': 'agency    agency branch  own    own    -'
};
export const attachments = {
  'example-file': { records: ['contact', 'listing', 'deal', 'member'], view: 'example.view', edit: 'example.edit' },
  'example-private': { records: ['contact'], view: 'example.view', edit: 'example.edit', sensitive: true }
};
export const notificationTypes = [{ id: 'exampleDrop', label: 'A listing price drops' }];

export function normalize(state) { state.exampleDates ??= []; }

export async function http({ method, parts, actor, snapshot, update, input, reply, csv }) {
  if (parts[0] === 'export' && method === 'GET') return csv('example.csv', [['title'], ...snapshot().exampleDates.map(row => [row.title])]);
  if (parts[0] !== 'dates') return;
  if (method === 'GET') return reply({ rows: snapshot().exampleDates.filter(row => can(actor, 'example.view', holdersOf.work(row))) });
  const data = await input();
  if (!validDate(data.due)) throw new HttpError(400, 'Choose a date.');
  await update((state, current) => {
    const found = findRecord(state, current, data.recordType, data.recordId);
    if (!canSeeRecord(current, found)) throw new HttpError(404, 'Record not found.');
    state.exampleDates.push({ id: data.id, recordType: data.recordType, recordId: data.recordId, title: data.title, due: data.due, ownerId: data.ownerId ?? current.id });
  });
  reply({ saved: true }, 201);
}

export const reminders = state => state.exampleDates.map(row => ({ key: row.id, recordType: row.recordType, recordId: row.recordId,
  ownerId: row.ownerId, due: row.due, title: row.title, ...(row.leadDays ? { leadDays: row.leadDays } : {}), ...(row.notifyManagers ? { notifyManagers: row.notifyManagers } : {}) }));

export function recordChanged(state, { recordType, recordId, reason, into }) {
  if (reason !== 'merge' && reason !== 'delete') return;
  if (reason === 'delete') state.exampleDates = state.exampleDates.filter(row => row.recordType !== recordType || row.recordId !== recordId);
  else for (const row of state.exampleDates) if (row.recordType === recordType && row.recordId === recordId) row.recordId = into;
}

const tagged = (state, contactId, tag) => state.contacts.some(row => row.id === contactId && row.tags.includes(tag));
export const contactFlags = (state, contactId) => tagged(state, contactId, 'quiet') ? [{ id: 'do-not-contact', label: 'Do not contact' }] : [];
export const draftBlock = (state, { contactId }) => tagged(state, contactId, 'quiet') ? 'Contact is on the do-not-contact list' : '';
export const recordNotes = (state, type, record) => state.exampleDates.filter(row => row.recordType === type && row.recordId === record.id).map(row => 'Next: ' + row.title);
export const exportData = state => ({ dates: state.exampleDates.length });

export function events(previous, next, roster) {
  const before = new Map(previous.listings.map(row => [row.id, row]));
  return next.listings.filter(row => before.get(row.id)?.price > row.price).flatMap(row => roster.members.map(member => ({
    memberId: member.id, type: 'exampleDrop', key: 'drop:' + row.id + ':' + row.price + ':' + member.id, title: 'Price drop', body: row.title, page: 'listings', recordId: row.id })));
}
