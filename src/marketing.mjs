// Marketing permission on a contact, and the agency's do-not-contact list (docs/marketing-permission.md). A record of
// what people said, shown before a message is started. Replying to someone who wrote first is never blocked.
import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { normalizeEmail, normalizePhone } from './contacts.mjs';
import { byId } from './record-index.mjs';
import { localDay, validDate } from './overview.mjs';
import { clean } from './work.mjs';
import { canSeeRecord, featureSettings, findRecord, saveFeatureSettings } from './feature-registry.mjs';
import { can } from './permissions.mjs';

export const name = 'marketing';
export const permissions = {
  //                 principal admin  branch  team agent read-only
  'marketing.edit': 'agency    agency branch  own  own   -',
  // The agency-wide do-not-contact list and the registry check.
  'marketing.list': 'agency    agency -       -    -     -'
};

export const statuses = ['not-asked', 'agreed', 'declined'];
export const ways = ['form', 'whatsapp', 'in-person', 'phone', 'other'];
export const maxImportBytes = 5 * 1024 * 1024;
export const maxListed = 1_000_000;
const buckets = 256;
const rowsPerTurn = 2000;
const sizeMessage = 'Choose a CSV file up to 5 MB (about 250,000 phone numbers). Split a bigger file and import the parts one at a time.';

export function normalize(state) {
  state.marketingPermissions ??= [];
  state.doNotContact ??= [];
  state.doNotContactLog ??= [];
}

// ---- The list. Tens of thousands of entries, so each row holds many as one string, picked by the value itself. ----

function bucketOf(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return 'dnc-' + ((hash >>> 0) % buckets).toString(16).padStart(2, '0');
}

const sets = new WeakMap();
const valuesOf = row => row.values ? row.values.split('\n') : [];
function setOf(row) {
  let set = sets.get(row);
  if (!set) {
    set = new Set(valuesOf(row));
    if (Object.isFrozen(row)) sets.set(row, set);
  }
  return set;
}

export function isListed(state, value) {
  const id = bucketOf(value);
  const rows = state.doNotContact ?? [];
  const row = Object.isFrozen(rows) ? byId(rows).get(id) : rows.find(entry => entry.id === id);
  return Boolean(row) && setOf(row).has(value);
}

const reachOf = contact => [...contact.phones ?? [], ...contact.emails ?? []];
const listedValues = (state, contact) => reachOf(contact).filter(value => isListed(state, value));
const listCounts = state => (state.doNotContact ?? []).reduce((total, row) =>
  ({ phones: total.phones + row.phones, emails: total.emails + row.emails }), { phones: 0, emails: 0 });

// Adds or removes values, rewriting only the rows they belong to. Returns how many really changed.
function change(state, values, remove = false) {
  const groups = new Map();
  for (const value of values) {
    const id = bucketOf(value);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(value);
  }
  const rows = new Map(state.doNotContact.map(row => [row.id, row]));
  let changed = 0;
  for (const [id, group] of groups) {
    const row = rows.get(id);
    const set = new Set(row ? valuesOf(row) : []);
    const before = set.size;
    for (const value of group) remove ? set.delete(value) : set.add(value);
    if (set.size === before) continue;
    changed += Math.abs(set.size - before);
    const list = [...set];
    const next = { values: list.join('\n'), phones: list.filter(value => !value.includes('@')).length, emails: list.filter(value => value.includes('@')).length };
    if (row) Object.assign(row, next);
    else state.doNotContact.push({ id, ...next });
  }
  return changed;
}

function log(state, actor, entry) {
  state.doNotContactLog = [...state.doNotContactLog.slice(-99), { id: randomUUID(), at: new Date().toISOString(), by: actor.id, ...entry }];
}

function addToList(state, actor, values, entry = {}) {
  const counts = listCounts(state);
  if (counts.phones + counts.emails + values.length > maxListed) {
    throw new HttpError(409, 'The do-not-contact list holds up to ' + maxListed.toLocaleString('en-ZA') + ' numbers and addresses.');
  }
  const added = change(state, values);
  log(state, actor, { action: 'added', ...entry, added });
  return added;
}

// ---- Reading what was typed or imported ----

// A phone number or email address in the form Sylon stores, or '' when it cannot be read. Spreadsheets drop the
// leading 0 of South African numbers, so nine digits starting 6, 7 or 8 are read as one.
export function listValue(raw) {
  // No real number or address is longer. Checked first: a pattern below takes minutes on a long hostile cell.
  const given = String(raw ?? '');
  if (given.length > maxCell) return '';
  const text = given.trim().replace(/^['"=]+|["']+$/g, '').replace(/^mailto:|^tel:/i, '');
  if (!text) return '';
  try {
    if (text.includes('@')) return normalizeEmail(text);
    return normalizePhone(/^[678]\d{8}$/.test(text.replace(/[\s().-]/g, '')) ? '0' + text : text);
  } catch (error) {
    if (error instanceof HttpError) return '';
    throw error;
  }
}

// One row at a time, so a large file can be read in turns. A stray quote is kept as text instead of stopping the file.
function* csvLines(source, delimiter) {
  let row = [], value = '', quoted = false;
  for (let index = source.charCodeAt(0) === 0xfeff ? 1 : 0; index < source.length; index++) {
    const char = source[index];
    if (quoted) {
      if (char !== '"') value += char;
      else if (source[index + 1] === '"') { value += '"'; index++; }
      else quoted = false;
    } else if (char === '"' && !value) quoted = true;
    else if (char === delimiter) { row.push(value); value = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index++;
      row.push(value);
      if (row.some(cell => cell.trim())) yield row;
      row = []; value = '';
    } else value += char;
  }
  row.push(value);
  if (row.some(cell => cell.trim())) yield row;
}

// The longest email address allowed, and more than any phone number. A cell holding several may be longer.
const maxCell = 254, maxCellList = 2000, maxColumns = 8;
const phoneHeading = /phone|mobile|cell|tel\b|telephone|msisdn|contact ?n|whatsapp|^number$/i;
const emailHeading = /e-?mail/i;
const turn = () => new Promise(resolve => setImmediate(resolve));

// Any CSV with a phone or email column. The registry's own layout is not known, so columns are found by their
// heading, or by what the first row holds when there is no heading.
export async function readList(csv) {
  if (typeof csv !== 'string' || !csv.trim()) throw new HttpError(400, 'Choose a CSV file with a phone or email column.');
  if (Buffer.byteLength(csv) > maxImportBytes) throw new HttpError(413, sizeMessage);
  const first = csv.slice(0, csv.search(/[\r\n]|$/));
  const delimiter = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let columns, count = 0, unreadable = 0;
  for (const cells of csvLines(csv, delimiter)) {
    if (!columns) {
      const short = cell => cell.length <= maxCell;
      // Every row is read once per column, so a file with thousands of "phone" columns is cut short.
      columns = cells.flatMap((cell, index) => short(cell) && (phoneHeading.test(cell.trim()) || emailHeading.test(cell)) ? [index] : []).slice(0, maxColumns);
      // A first row that itself holds a number or address is data, not a heading.
      const data = cells.flatMap((cell, index) => short(cell) && /^[\s'"+(]*\d[\d\s().-]{7,}$|@.+\./.test(cell) && listValue(cell) ? [index] : []);
      if (!data.length) {
        if (!columns.length) throw new HttpError(400, 'No phone or email column was found. Name a column "phone" or "email" and try again.');
        continue;
      }
      columns = [...new Set([...data, ...columns])].slice(0, maxColumns);
    }
    count++;
    const found = columns.flatMap(index => {
      const cell = cells[index] ?? '';
      return cell && cell.length <= maxCellList ? cell.split(/[|;]/).map(listValue) : [];
    }).filter(Boolean);
    if (found.length) rows.push(found);
    else unreadable++;
    if (count % rowsPerTurn === 0) await turn();
  }
  if (!count) throw new HttpError(400, 'The file has no rows to read.');
  return { rows, count, unreadable };
}

// ---- Permission on a contact ----

const nameOf = (actor, id) => actor.members.find(row => row.id === id)?.name ?? (id === actor.id ? 'You' : 'A former member');
const permissionOf = (state, contactId) => (state.marketingPermissions ?? []).find(row => row.id === contactId);
const entryOf = ({ status, how, date, note, by, at }) => ({ status, how, date, note, by, at });

export function savePermission(state, actor, contactId, data) {
  const { status } = data;
  if (!statuses.includes(status)) throw new HttpError(400, 'Choose Not asked, Agreed or Declined.');
  const asked = status !== 'not-asked';
  const how = asked ? data.how ?? '' : '';
  const date = asked ? data.date || localDay() : '';
  if (how && !ways.includes(how)) throw new HttpError(400, 'Choose how the answer was given.');
  if (date && (!validDate(date) || date > localDay())) throw new HttpError(400, 'Choose the day it was said, today or earlier.');
  const note = clean(data.note, 'a note', 500);
  const previous = permissionOf(state, contactId);
  const next = { status, how, date, note };
  if (previous ? Object.entries(next).every(([key, value]) => previous[key] === value) : !asked && !note) return false;
  const entry = { ...next, by: actor.id, at: new Date().toISOString() };
  const row = { id: contactId, ...entry, history: [...previous?.history ?? [], entry].slice(-100) };
  if (previous) state.marketingPermissions[state.marketingPermissions.findIndex(item => item.id === contactId)] = row;
  else state.marketingPermissions.push(row);
}

export function contactFlags(state, contactId) {
  const contact = byId(state.contacts).get(contactId);
  if (!contact) return [];
  if (listedValues(state, contact).length) return [{ id: 'do-not-contact', label: 'Do not contact' }];
  return permissionOf(state, contactId)?.status === 'agreed' ? [] : [{ id: 'no-marketing-permission', label: 'No marketing permission' }];
}

// Only the list stops an automated draft, and never the answer to an enquiry that has just come in.
export function draftBlock(state, { contactId, trigger }) {
  if (trigger === 'lead-arrived') return '';
  const contact = byId(state.contacts).get(contactId);
  return contact && listedValues(state, contact).length ? 'Contact is on the do-not-contact list' : '';
}

export function recordChanged(state, { recordType, recordId, reason, into }) {
  if (recordType !== 'contact' || (reason !== 'merge' && reason !== 'delete')) return;
  const row = permissionOf(state, recordId);
  if (!row) return;
  state.marketingPermissions = state.marketingPermissions.filter(item => item.id !== recordId);
  if (reason === 'delete') return;
  const kept = permissionOf(state, into);
  // The most recent answer stands; both histories are kept.
  const answered = [kept, row].filter(Boolean).sort((a, b) => Number(b.status !== 'not-asked') - Number(a.status !== 'not-asked') || b.at.localeCompare(a.at))[0];
  const history = [...kept?.history ?? [], ...row.history].sort((a, b) => a.at.localeCompare(b.at)).slice(-100);
  state.marketingPermissions = [...state.marketingPermissions.filter(item => item.id !== into), { id: into, ...entryOf(answered), history }];
}

// ---- The monthly registry check ----

export function nextMonth(day) {
  const [year, month, date] = day.split('-').map(Number);
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date, last))).toISOString().slice(0, 10);
}

// Off until the first check is recorded or a manager turns it on.
const reminding = settings => settings.remind ?? Boolean(settings.lastCheck);

export function reminders(state) {
  const settings = featureSettings(state, name);
  const from = settings.lastCheck || settings.since;
  if (!reminding(settings) || !from) return [];
  return [{ key: 'registry-check', recordType: 'agency', recordId: 'agency', ownerId: '', title: 'Check numbers against the opt-out registry',
    due: settings.lastCheck ? nextMonth(settings.lastCheck) : from, leadDays: [3, 0], action: 'marketing.list', page: 'do-not-contact' }];
}

// Nothing is added to the workspace export until something has been recorded.
export function exportData(state) {
  const doNotContact = state.doNotContact.flatMap(valuesOf);
  const lastRegistryCheck = featureSettings(state, name).lastCheck ?? '';
  if (!state.marketingPermissions.length && !doNotContact.length && !lastRegistryCheck) return undefined;
  return { permissions: state.marketingPermissions, doNotContact, lastRegistryCheck };
}

// ---- Routes ----

export async function http({ method, parts, actor, snapshot, update, input, reply, csv }) {
  const [area, id, action] = parts;
  const manage = person => { if (!can(person, 'marketing.list')) throw new HttpError(403, 'Only an agency manager can manage the do-not-contact list.'); };

  if (area === 'contact' && id) {
    const open = (state, person) => {
      const found = findRecord(state, person, 'contact', id);
      if (!canSeeRecord(person, found)) throw new HttpError(404, 'Contact not found.');
      return found;
    };
    const view = (state, person) => {
      const { record, holders } = open(state, person);
      const row = permissionOf(state, id);
      return {
        status: row?.status ?? 'not-asked', how: row?.how ?? '', date: row?.date ?? '', note: row?.note ?? '',
        history: (row?.history ?? []).map(entry => ({ ...entry, byName: nameOf(person, entry.by) })).reverse(),
        listed: listedValues(state, record), hasDetails: reachOf(record).length > 0,
        canEdit: can(person, 'marketing.edit', holders), canList: can(person, 'marketing.list')
      };
    };
    if (method === 'GET' && !action) return reply(view(snapshot(), actor));
    const save = async apply => {
      await update((state, person) => {
        const found = open(state, person);
        return apply(state, person, found);
      });
      return reply(view(snapshot(), actor));
    };
    if (method === 'PUT' && !action) {
      const data = await input();
      return save((state, person, { record, holders }) => {
        if (!can(person, 'marketing.edit', holders)) throw new HttpError(403, 'Ask the assigned agent or an agency manager to record this.');
        if (record.mergedInto) throw new HttpError(409, 'This contact was merged into another record.');
        return savePermission(state, person, id, data);
      });
    }
    if (method === 'POST' && (action === 'block' || action === 'unblock')) {
      return save((state, person, { record }) => {
        manage(person);
        const values = reachOf(record);
        if (!values.length) throw new HttpError(400, 'Add a phone number or email address to this contact first.');
        if (action === 'block') addToList(state, person, values);
        else log(state, person, { action: 'removed', removed: change(state, values, true) });
      });
    }
    return;
  }

  // Everything below is the agency's list.
  manage(actor);
  const summary = () => {
    const state = snapshot();
    const settings = featureSettings(state, name);
    return { ...listCounts(state), lastCheck: settings.lastCheck ?? '', remind: reminding(settings),
      due: reminders(state)[0]?.due ?? '', canExport: can(actor, 'contact.export'),
      log: state.doNotContactLog.slice(-10).reverse().map(({ id: key, by, ...row }) => ({ ...row, byName: nameOf(actor, by) })) };
  };
  if (area === 'list' && method === 'GET') return reply(summary());

  if (area === 'registry-export' && method === 'GET') {
    if (!can(actor, 'contact.export')) throw new HttpError(403, 'You do not have access to export contact details.');
    const contacts = snapshot().contacts.filter(row => !row.archivedAt && !row.mergedInto);
    // Numbers without the + so that spreadsheets and upload forms keep them as they are.
    const values = [...new Set(contacts.flatMap(row => [...(row.phones ?? []).map(phone => phone.slice(1)), ...row.emails ?? []]))];
    return csv('contacts-for-registry-check.csv', [['phone', 'email'], ...values.map(value => value.includes('@') ? ['', value] : [value, ''])]);
  }

  if (area === 'check' && method === 'POST') {
    const value = listValue((await input()).value);
    if (!value) throw new HttpError(400, 'Enter a phone number or email address.');
    return reply({ value, listed: isListed(snapshot(), value) });
  }

  if ((area === 'add' || area === 'remove') && method === 'POST') {
    const typed = String((await input()).values ?? '').split(/[\n,;|]/).map(value => value.trim()).filter(Boolean);
    if (!typed.length || typed.length > 500) throw new HttpError(400, 'Enter 1 to 500 phone numbers or email addresses, one per line.');
    const values = typed.map(listValue);
    const unreadable = values.filter(value => !value).length;
    let changed = 0;
    await update((state, person) => {
      manage(person);
      const readable = [...new Set(values.filter(Boolean))];
      if (!readable.length) return false;
      if (area === 'add') changed = addToList(state, person, readable);
      else {
        changed = change(state, readable, true);
        log(state, person, { action: 'removed', removed: changed });
      }
    });
    return reply({ changed, unreadable, ...summary() });
  }

  if (area === 'import' && method === 'POST') {
    const data = await input(maxImportBytes * 2 + 4096);
    const file = clean(data.name, 'a filename', 120);
    const { rows, count, unreadable } = await readList(data.csv);
    const state = snapshot();
    const known = new Set(state.contacts.filter(row => !row.archivedAt).flatMap(reachOf));
    const values = new Set();
    let matched = 0;
    for (let index = 0; index < rows.length; index++) {
      if (rows[index].some(value => known.has(value))) matched++;
      for (const value of rows[index]) values.add(value);
      if (index % rowsPerTurn === 0) await turn();
    }
    let added = 0;
    await update((next, person) => {
      manage(person);
      added = values.size ? addToList(next, person, [...values], { name: file, rows: count, matched, unreadable }) : 0;
    });
    return reply({ rows: count, matched, added, already: values.size - added, unreadable, ...summary() });
  }

  if (area === 'registry' && method === 'PUT') {
    const data = await input();
    const values = {};
    if (data.lastCheck !== undefined) {
      if (data.lastCheck && (!validDate(data.lastCheck) || data.lastCheck > localDay())) throw new HttpError(400, 'Choose the day of the check, today or earlier.');
      values.lastCheck = data.lastCheck;
    }
    if (data.remind !== undefined) {
      if (typeof data.remind !== 'boolean') throw new HttpError(400, 'Choose whether to be reminded.');
      Object.assign(values, { remind: data.remind, since: localDay() });
    }
    await update((state, person) => { manage(person); saveFeatureSettings(state, name, values); });
    return reply(summary());
  }
}
