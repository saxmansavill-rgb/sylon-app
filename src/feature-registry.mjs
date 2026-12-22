// What a feature can plug into (docs/features.md). Features are listed in features.mjs; this file holds the list and
// calls each one, so the server, notifications and exports never name a feature. Feature modules import from here,
// never from features.mjs.
import { validDate, localDay } from './overview.mjs';
import { actorFor, addAction, can, holdersOf } from './permissions.mjs';

export const recordTypes = ['contact', 'listing', 'deal', 'appointment', 'member', 'agency'];
const features = [];
const purposes = new Map();

export function registerFeature(feature) {
  const name = feature?.name;
  if (typeof name !== 'string' || !/^[a-z][a-z-]{1,40}$/.test(name)) throw new Error('A feature needs a name in lower case.');
  if (features.some(row => row.name === name)) throw new Error('Two features are called ' + name + '.');
  for (const [action, row] of Object.entries(feature.permissions ?? {})) addAction(action, row);
  for (const [id, purpose] of Object.entries(feature.attachments ?? {})) {
    if (!/^[a-z][a-z-]{1,40}$/.test(id) || purposes.has(id)) throw new Error('Choose another attachment purpose than ' + id + '.');
    if (!purpose.records?.every(type => recordTypes.includes(type) && type !== 'appointment') || !purpose.view || !purpose.edit) {
      throw new Error('An attachment purpose names its record types and its view and edit actions: ' + id + '.');
    }
    purposes.set(id, { ...purpose, id });
  }
  features.push(feature);
}

export const registeredFeatures = () => features;
export const featureNamed = name => features.find(row => row.name === name);
export const attachmentPurpose = id => purposes.get(id);
export const featureNotificationTypes = () => features.flatMap(row => row.notificationTypes ?? []);

// An agency's own choices for a feature (a checklist, a VAT rate, a number of days).
export const featureSettings = (state, name) => state.featureSettings?.[name] ?? {};
export function saveFeatureSettings(state, name, values) {
  state.featureSettings = { ...state.featureSettings, [name]: { ...featureSettings(state, name), ...values } };
  return state.featureSettings[name];
}

// New collections start empty; existing rows are never rewritten.
export function normalizeFeatures(state) {
  state.attachments ??= [];
  state.attachmentAudit ??= [];
  state.featureSettings ??= {};
  state.reminderDismissals ??= [];
  state.reminderLog ??= [];
  for (const feature of features) feature.normalize?.(state);
}

const collections = { contact: 'contacts', listing: 'listings', deal: 'deals', appointment: 'calendar' };

// The record a section, attachment or reminder belongs to: who holds it and the action that lets someone see it.
// Members and the agency have no view action of their own, so whatever is attached to them brings its own.
export function findRecord(state, actor, recordType, recordId) {
  if (recordType === 'agency') return recordId === 'agency' ? { record: { id: 'agency' }, name: 'Agency', holders: {} } : null;
  if (recordType === 'member') {
    const member = actor.members.find(row => row.id === recordId);
    if (!member && recordId !== actor.id) return null;
    return { record: member ?? { id: recordId }, name: member?.name || 'You', holders: holdersOf.member(recordId) };
  }
  const record = state[collections[recordType]]?.find(row => row.id === recordId);
  if (!record) return null;
  if (recordType === 'contact') return { record, name: record.name, holders: holdersOf.contact(record), view: 'contact.view' };
  if (recordType === 'listing') return { record, name: record.title, holders: holdersOf.listing(record, actor), view: 'listing.view' };
  if (recordType === 'deal') return { record, name: record.title, holders: holdersOf.work(record), view: 'deal.view' };
  return { record, name: record.title, holders: holdersOf.appointment(record), view: 'appointment.view' };
}

export const canSeeRecord = (actor, found) => Boolean(found) && (!found.view || can(actor, found.view, found.holders));

// ---- Contact flags: what to show before Sylon starts a message, and whether to stop an automated draft. ----

export const contactFlags = (state, contactId) => features.flatMap(row => row.contactFlags?.(state, contactId) ?? []);
export function draftBlock(state, draft) {
  for (const feature of features) {
    const reason = feature.draftBlock?.(state, draft);
    if (reason) return reason;
  }
  return '';
}

export const recordNotes = (state, recordType, record, actor) => features.flatMap(row => row.recordNotes?.(state, recordType, record, actor) ?? []);

// Why this person may not give a contact to someone else or merge it, or ''.
export const ownerLock = (state, actor, contact) => features.map(row => row.ownerLock?.(state, actor, contact)).find(Boolean) ?? '';

// Fields of a record this person may see but not change, with the reason to show beside each.
export const fieldLocks = (state, recordType, record, actor) => Object.assign({}, ...features.map(row => row.fieldLocks?.(state, recordType, record, actor)));

// What a deal's commission becomes when the deal is saved (a percentage follows the price), or undefined.
export function commissionOnSave(state, change) {
  for (const feature of features) {
    const total = feature.commissionOnSave?.(state, change);
    if (total !== undefined) return total;
  }
}

// ---- Reminders ----

export const hasReminders = () => features.some(row => row.reminders);
export const daysUntil = (today, due) => Math.round((Date.parse(due) - Date.parse(today)) / 86_400_000);
const defaultLeadDays = [7, 2];

// Every feature's dated rows, with keys made unique by the feature's name. A feature that fails is left out rather
// than taking the workspace down with it.
export function collectReminders(state, today, context) {
  const rows = [];
  for (const feature of features) {
    if (!feature.reminders) continue;
    try {
      for (const row of feature.reminders(state, today, context) ?? []) {
        if (!row?.key || !recordTypes.includes(row.recordType) || !row.recordId || !validDate(row.due) || !row.title) continue;
        const leadDays = (row.leadDays ?? defaultLeadDays).filter(day => Number.isInteger(day) && day >= 0);
        rows.push({ ...row, key: feature.name + ':' + row.key, feature: feature.name, ownerId: row.ownerId ?? '', leadDays });
      }
    } catch (error) { console.error('Reminders from ' + feature.name + ' could not be read.', error.code ?? error.name); }
  }
  return rows;
}

// Rows this person may see (filtered by reach like tasks, and by the record they belong to), not dismissed, that are
// overdue or close enough to show: 30 days ahead, or the longest lead time the row asks for.
export function remindersFor(state, actor, today = localDay(), rows = collectReminders(state, today, { actor, roster: actor, agency: actor.agency })) {
  const dismissed = new Map((state.reminderDismissals ?? []).filter(row => row.memberId === actor.id && row.until > today).map(row => [row.key, row.due]));
  const visible = [];
  for (const row of rows) {
    if (dismissed.get(row.key) === row.due) continue;
    if (daysUntil(today, row.due) > Math.max(30, ...row.leadDays)) continue;
    if (!can(actor, row.action ?? 'task.view', holdersOf.work(row))) continue;
    const found = findRecord(state, actor, row.recordType, row.recordId);
    if (!canSeeRecord(actor, found) || found.record.archivedAt || found.record.outcome === 'Archived') continue;
    visible.push({ key: row.key, recordType: row.recordType, recordId: row.recordId, recordName: found.name, ownerId: row.ownerId,
      due: row.due, days: daysUntil(today, row.due), title: row.title, page: row.page ?? '', leadDays: row.leadDays });
  }
  return visible.sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title) || a.key.localeCompare(b.key));
}

export function dismissReminder(state, actor, { key, days }, today = localDay()) {
  if (!Number.isInteger(days) || days < 0 || days > 365) return false;
  const row = collectReminders(state, today, { actor, roster: actor, agency: actor.agency }).find(entry => entry.key === key);
  if (!row) return false;
  const id = actor.id + '|' + key;
  const until = new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
  state.reminderDismissals = [...(state.reminderDismissals ?? []).filter(entry => entry.id !== id && entry.until > today),
    ...(days ? [{ id, memberId: actor.id, key, due: row.due, until }] : [])];
  return true;
}

// One digest per member per day, and only when something has newly reached one of its lead days (or the day itself).
// `log` entries to save once it is sent, so a restart or a later scan never says the same thing twice.
export function reminderDigests(state, roster, today, managers) {
  if (!hasReminders()) return [];
  const rows = collectReminders(state, today, { roster, agency: true });
  if (!rows.length) return [];
  const logged = new Map((state.reminderLog ?? []).map(row => [row.id, row.stage]));
  const unowned = new Set(managers(roster, 'task.edit'));
  const digests = [];
  for (const member of roster.members) {
    const actor = actorFor({ id: member.id, role: member.role, agency: true, members: roster.members, teams: roster.teams, branches: roster.branches ?? [] });
    const mine = rows.filter(row => row.ownerId === member.id || (!row.ownerId && unowned.has(member.id)) ||
      (row.notifyManagers && managers(roster, row.notifyManagers, holdersOf.member(row.ownerId)).includes(member.id)));
    if (!mine.length) continue;
    const due = new Map(mine.map(row => [row.key, row]));
    const fresh = [];
    for (const shown of remindersFor(state, actor, today, mine)) {
      const stage = [0, ...due.get(shown.key).leadDays].filter(day => shown.days <= day).sort((a, b) => a - b)[0];
      if (stage === undefined) continue;
      const id = member.id + '|' + shown.key + '|' + shown.due;
      if (!(logged.get(id) <= stage)) fresh.push({ id, stage, title: shown.title, due: shown.due });
    }
    if (fresh.length) digests.push({ memberId: member.id, key: 'reminders:' + member.id + ':' + today, fresh });
  }
  return digests;
}

export function logReminders(state, digests, today) {
  const sent = new Map(digests.flatMap(row => row.fresh.map(({ id, stage }) => [id, { id, stage, at: today }])));
  const old = new Date(Date.parse(today) - 400 * 86_400_000).toISOString().slice(0, 10);
  state.reminderLog = [...(state.reminderLog ?? []).filter(row => !sent.has(row.id) && row.at > old), ...sent.values()];
}

export function featureEvents(previous, next, roster) {
  return features.flatMap(feature => {
    try { return (feature.events?.(previous, next, roster) ?? []).filter(event => roster.members.some(row => row.id === event.memberId))
      .map(event => ({ type: 'reminders', page: '', ...event, key: feature.name + ':' + event.key })); }
    catch (error) { console.error('Notifications from ' + feature.name + ' could not be read.', error.code ?? error.name); return []; }
  });
}
