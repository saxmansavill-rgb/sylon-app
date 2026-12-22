import { ownerLock } from './feature-registry.mjs';
import { randomUUID } from 'node:crypto';
import { byId } from './record-index.mjs';
import { phoneDigits, searcher, searchFields } from './search.mjs';
import { HttpError } from './listing-details.mjs';
import { validDate } from './overview.mjs';
import { csvRows } from './history.mjs';
import { can, holdersOf, must } from './permissions.mjs';

export const contactStages = ['New', 'Working', 'Nurture', 'Client', 'Closed'];
const contactTypes = ['Buyer', 'Seller', 'Tenant', 'Landlord', 'Other'];
const channels = ['WhatsApp', 'Email', 'Phone', 'SMS'];

function text(value, label, max, required = false) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if ((required && !clean) || clean.length > max || (value != null && typeof value !== 'string')) {
    throw new HttpError(400, 'Enter a valid ' + label + ' (up to ' + max + ' characters).');
  }
  return clean;
}

export function normalizePhone(value) {
  let cleaned = text(value, 'phone number', 35).replace(/[\s().-]/g, '');
  if (!cleaned) return '';
  if (/^0\d{9}$/.test(cleaned)) cleaned = '+27' + cleaned.slice(1);
  if (/^00\d+$/.test(cleaned)) cleaned = '+' + cleaned.slice(2);
  if (!/^\+?[1-9]\d{6,14}$/.test(cleaned)) throw new HttpError(400, 'Enter a valid phone number with its country code.');
  return cleaned.startsWith('+') ? cleaned : '+' + cleaned;
}

export function normalizeEmail(value) {
  const cleaned = text(value, 'email address', 254).toLowerCase();
  if (cleaned && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) throw new HttpError(400, 'Enter a valid email address.');
  return cleaned;
}

function list(value, label, max, normalize) {
  if (!Array.isArray(value) || value.length > max) throw new HttpError(400, 'Choose up to ' + max + ' ' + label + '.');
  return [...new Set(value.map(normalize).filter(Boolean))];
}

function fields(value) {
  if (!Array.isArray(value) || value.length > 20) throw new HttpError(400, 'Add up to 20 custom fields.');
  const names = new Set();
  return value.map(row => {
    const name = text(row?.name, 'field name', 60, true);
    if (names.has(name.toLowerCase())) throw new HttpError(400, 'Use a different name for each field.');
    names.add(name.toLowerCase());
    const { type, value } = row;
    const valid = type === 'text' ? typeof value === 'string' && value.length <= 240
      : type === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : type === 'date' ? typeof value === 'string' && validDate(value)
      : type === 'boolean' && typeof value === 'boolean';
    if (!valid) throw new HttpError(400, 'Enter a valid value for ' + name + '.');
    return { name, type, value };
  });
}

function buildContact(data, previous, workspace, actor) {
  const stage = data.stage ?? previous?.stage ?? 'New';
  const kind = data.kind ?? previous?.kind ?? 'Other';
  if (!contactStages.includes(stage) || !contactTypes.includes(kind)) throw new HttpError(400, 'Choose a contact stage and type.');
  const ownerId = data.ownerId ?? previous?.ownerId ?? actor.id ?? '';
  // A new contact is its creator's; read-only members add none.
  if (!previous) must(actor, 'contact.edit', { members: [actor.id] }, 'Read-only members cannot add contacts.');
  if (ownerId !== (previous?.ownerId ?? actor.id ?? '') && !(can(actor, 'contact.assign', holdersOf.contact(previous ?? {})) && can(actor, 'contact.assign', { members: [ownerId] }))) {
    throw new HttpError(403, 'Only an agency manager can reassign contacts.');
  }
  if (ownerId && ownerId !== previous?.ownerId && !actor.memberIds.includes(ownerId)) throw new HttpError(400, 'Choose an active agency member.');
  const relatedIds = list(data.relatedIds ?? previous?.relatedIds ?? [], 'related people', 20, id => {
    if (id === previous?.id || !workspace.contacts.some(row => row.id === id && !row.archivedAt)) {
      throw new HttpError(400, 'Choose another active contact as a related person.');
    }
    return id;
  });
  const blockedChannels = list(data.blockedChannels ?? previous?.blockedChannels ?? [], 'contact restrictions', 4, channel => {
    if (!channels.includes(channel)) throw new HttpError(400, 'Choose an available communication channel.');
    return channel;
  });
  return {
    id: previous?.id ?? randomUUID(),
    name: text(data.name ?? previous?.name, 'contact name', 100, true),
    phones: list(data.phones ?? previous?.phones ?? [], 'phone numbers', 8, normalizePhone),
    emails: list(data.emails ?? previous?.emails ?? [], 'email addresses', 8, normalizeEmail),
    stage, kind, ownerId, blockedChannels, relatedIds,
    source: text(data.source ?? previous?.source, 'source', 120),
    notes: text(data.notes ?? previous?.notes, 'notes', 4000),
    tags: list(data.tags ?? previous?.tags ?? [], 'tags', 24, value => text(value, 'tag', 35)),
    customFields: fields(data.customFields ?? previous?.customFields ?? []),
    createdAt: previous?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...(previous?.archivedAt ? { archivedAt: previous.archivedAt } : {})
  };
}

function legacyContact(conversation) {
  return {
    id: 'legacy-' + conversation.id, name: conversation.contact, phones: [], emails: [], stage: 'New', kind: 'Other',
    ownerId: '', source: 'Manual conversation', tags: [], notes: '', blockedChannels: [], relatedIds: [],
    customFields: [], createdAt: conversation.updatedAt, updatedAt: conversation.updatedAt
  };
}

export function normalizeContacts(workspace) {
  workspace.contacts ??= [];
  const known = new Set(workspace.contacts.map(row => row.id));
  for (const conversation of workspace.conversations) {
    if (conversation.contactId || !conversation.contact?.trim()) continue;
    const contact = legacyContact(conversation);
    if (!known.has(contact.id)) {
      workspace.contacts.push(contact);
      known.add(contact.id);
    }
    conversation.contactId = contact.id;
  }
}

export function linkConversation(workspace, record, previous, requested, actor) {
  const id = requested ?? previous?.contactId;
  if (id) {
    const contact = workspace.contacts.find(row => row.id === id && (!row.archivedAt || id === previous?.contactId));
    if (!contact) throw new HttpError(400, 'Choose an active contact in this workspace.');
    record.contactId = contact.id;
    if (requested) record.contact = contact.name;
    return;
  }
  const contact = buildContact({ name: record.contact, source: 'Manual conversation' }, null, workspace, actor);
  workspace.contacts.push(contact);
  record.contactId = contact.id;
}

function findContact(workspace, id) {
  const contact = workspace.contacts.find(row => row.id === id);
  if (!contact) throw new HttpError(404, 'Contact not found.');
  return contact;
}

function requireEdit(contact, actor) {
  if (!can(actor, 'contact.edit', holdersOf.contact(contact))) throw new HttpError(403, 'Ask the assigned agent or an agency manager to make this change.');
}

function requireUnlocked(workspace, actor, contacts) {
  for (const contact of contacts) {
    const reason = ownerLock(workspace, actor, contact);
    if (reason) throw new HttpError(403, reason);
  }
}

function audit(workspace, actor, action, ids) {
  (workspace.crmAudit ??= []).push({ id: randomUUID(), actorId: actor.id, action, contactIds: ids, at: new Date().toISOString() });
}

export function saveContact(workspace, id, data, actor, matches) {
  const previous = id ? findContact(workspace, id) : null;
  if (previous) {
    requireEdit(previous, actor);
    if (previous.mergedInto) throw new HttpError(409, 'This contact was merged into another record.');
    if (!matches(previous)) throw new HttpError(412, 'This contact changed. Reopen it to load the latest details.');
  }
  const contact = buildContact(data, previous, workspace, actor);
  if (previous && contact.ownerId !== previous.ownerId) requireUnlocked(workspace, actor, [previous]);
  if (previous?.demoDataset) Object.assign(contact, { demo: previous.demo === true, demoDataset: previous.demoDataset });
  if (previous) workspace.contacts[workspace.contacts.indexOf(previous)] = contact;
  else workspace.contacts.push(contact);
  audit(workspace, actor, previous ? 'edit' : 'create', [contact.id]);
  return contact;
}

// Contacts sorted by name, worked out once per saved contact list (saved lists are frozen; see draft.mjs).
const sortedByName = new WeakMap();
function contactsByName(contacts) {
  let sorted = sortedByName.get(contacts);
  if (!sorted) {
    sorted = [...contacts].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (Object.isFrozen(contacts)) sortedByName.set(contacts, sorted);
  }
  return sorted;
}

// Full-text search on name, phones, emails, tags, notes, area and source; a phone-like search also finds its
// digits anywhere in a number, with a leading 0 read as +27.
function contactMatcher(text) {
  const words = searcher(text, 'contacts', searchFields.contacts);
  const digits = phoneDigits(text);
  const local = digits[0] === '0' ? '27' + digits.slice(1) : '';
  return row => words(row) ||
    (Boolean(digits) && row.phones.some(value => { const number = value.replace(/\D/g, ''); return number.includes(digits) || (local && number.startsWith(local)); }));
}

// Choices for a contact picker: the contacts named by id, or the first matches for a search.
export function contactOptions(workspace, query) {
  const ids = (query.get('ids') ?? '').split(',').filter(Boolean).slice(0, 50);
  const index = byId(workspace.contacts);
  const archived = query.get('archived') === 'any';
  const matches = contactMatcher(query.get('q'));
  const rows = ids.length ? ids.map(id => index.get(id)).filter(Boolean)
    : contactsByName(workspace.contacts).filter(row => (archived || !row.archivedAt) && !row.mergedInto && matches(row)).slice(0, 25);
  return { items: rows.map(({ id, name, archivedAt }) => ({ id, name, archived: Boolean(archivedAt) })) };
}

// `agent` (F7, checked by the caller) keeps one member's contacts.
export function contactList(workspace, query, agent = '') {
  const stage = query.get('stage');
  const archived = query.get('archived') === '1';
  const sort = query.get('sort') ?? 'name';
  const page = Number(query.get('page') ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || !['name', 'recent'].includes(sort) || (stage && !contactStages.includes(stage))) {
    throw new HttpError(400, 'Choose valid contact filters.');
  }
  const matches = contactMatcher(query.get('q'));
  const filtered = contactsByName(workspace.contacts).filter(row => Boolean(row.archivedAt) === archived && (!agent || row.ownerId === agent) && (!stage || row.stage === stage) && matches(row));
  const results = sort === 'recent' ? filtered.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')) : filtered;
  return { results, page, pageSize: 25 };
}

export function profile(workspace, id) {
  const contact = findContact(workspace, id);
  const conversations = workspace.conversations.filter(row => row.contactId === id);
  const ids = new Set(conversations.map(row => row.id));
  const listingIds = new Set(conversations.map(row => row.listingId).filter(Boolean));
  return {
    contact, conversations: conversations.map(({ id, channel, updatedAt, nextAction }) => ({ id, channel, updatedAt, nextAction })),
    listings: workspace.listings.filter(row => listingIds.has(row.id)).map(({ id, title }) => ({ id, title })),
    appointments: workspace.calendar.filter(row => ids.has(row.conversationId)),
    activity: (workspace.activity ?? []).filter(row => row.source !== 'whatsapp' && ids.has(row.recordId)).slice(-20).reverse(),
    related: workspace.contacts.filter(row => !row.archivedAt && (contact.relatedIds.includes(row.id) || row.relatedIds.includes(id))).map(({ id, name }) => ({ id, name }))
  };
}

export function contactAction(workspace, id, data, actor, matches) {
  const contact = findContact(workspace, id);
  requireEdit(contact, actor);
  if (!matches(contact)) throw new HttpError(412, 'This contact changed. Reopen it to load the latest details.');
  if (contact.mergedInto) throw new HttpError(409, 'This contact was merged into another record.');
  const at = new Date().toISOString();
  if (data.action === 'archive') contact.archivedAt ??= at;
  else if (data.action === 'restore') delete contact.archivedAt;
  else throw new HttpError(400, 'Choose a contact action.');
  contact.updatedAt = at;
  audit(workspace, actor, data.action, [id]);
  return contact;
}

export function mergeContacts(workspace, data, actor, version) {
  must(actor, 'contact.assign', undefined, 'Only an agency manager can merge contacts.');
  const main = findContact(workspace, data.primaryId);
  const duplicate = findContact(workspace, data.duplicateId);
  if (![main, duplicate].every(row => can(actor, 'contact.assign', holdersOf.contact(row)))) throw new HttpError(403, 'Only an agency manager can merge contacts.');
  if (main === duplicate || main.archivedAt || duplicate.archivedAt) throw new HttpError(400, 'Choose two different active contacts.');
  requireUnlocked(workspace, actor, [main, duplicate]);
  if (version(main) !== data.primaryVersion || version(duplicate) !== data.duplicateVersion) throw new HttpError(412, 'Review the latest versions of both contacts before merging.');
  const at = new Date().toISOString();
  for (const key of ['phones', 'emails', 'tags', 'blockedChannels']) main[key] = [...new Set([...main[key], ...duplicate[key]])];
  main.relatedIds = [...new Set([...main.relatedIds, ...duplicate.relatedIds])].filter(id => id !== main.id && id !== duplicate.id);
  main.customFields.push(...duplicate.customFields.filter(field => !main.customFields.some(row => row.name.toLowerCase() === field.name.toLowerCase())));
  if (main.phones.length > 8 || main.emails.length > 8 || main.tags.length > 24 || main.relatedIds.length > 20 || main.customFields.length > 20) {
    throw new HttpError(409, 'Remove excess contact methods, tags, relationships or fields before merging.');
  }
  if (duplicate.notes && !main.notes) main.notes = duplicate.notes;
  else if (duplicate.notes && duplicate.notes !== main.notes) {
    const notes = main.notes + '\n\n' + duplicate.notes;
    if (notes.length > 4000) throw new HttpError(409, 'Shorten the notes before merging these contacts.');
    main.notes = notes;
  }
  main.updatedAt = at;
  duplicate.archivedAt = at;
  duplicate.mergedInto = main.id;
  for (const row of workspace.conversations) {
    if (row.contactId === duplicate.id) row.contactId = main.id;
  }
  for (const row of workspace.contacts) {
    if (row.relatedIds.includes(duplicate.id)) row.relatedIds = [...new Set(row.relatedIds.map(id => id === duplicate.id ? main.id : id))];
  }
  audit(workspace, actor, 'merge', [main.id, duplicate.id]);
  return main.id;
}

function parseCsv(source) {
  const rows = [];
  let row = [], value = '', quoted = false, closed = false;
  for (let i = source.charCodeAt(0) === 0xfeff ? 1 : 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') value += char;
      else if (source[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
      continue;
    }
    if (char === ',') { row.push(value); value = ''; closed = false; }
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      rows.push([...row, value]); row = []; value = ''; closed = false;
    } else if (!closed && char === '"' && !value) quoted = true;
    else if (closed || char === '"') throw new HttpError(400, 'The CSV contains an invalid quote.');
    else value += char;
  }
  if (quoted) throw new HttpError(400, 'The CSV contains an unclosed quote.');
  if (row.length || value) rows.push([...row, value]);
  return rows.filter(row => row.some(cell => cell.trim()));
}

export function importContacts(workspace, data, actor) {
  must(actor, 'contact.import', undefined, 'Only an agency manager can import contacts.');
  if (typeof data.csv !== 'string' || data.csv.length > 250_000) throw new HttpError(400, 'Choose a CSV file up to 250,000 characters.');
  const [header = [], ...rows] = parseCsv(data.csv);
  if (header.length > 80) throw new HttpError(400, 'Choose a CSV with at most 80 columns.');
  if (rows.length < 1 || rows.length > 500) throw new HttpError(400, 'Include 1 to 500 contacts per file.');
  if (data.inspect === true) return { header, rowCount: rows.length };
  const position = key => header.findIndex(value => value.trim().toLowerCase() === key);
  const columns = Object.fromEntries(['name', 'email', 'phone', 'stage', 'source', 'type', 'tags'].map(key => {
    const index = data.columns?.[key] ?? position(key);
    if (!Number.isInteger(index) || index < -1 || index >= header.length) throw new HttpError(400, 'Choose valid CSV columns.');
    return [key, index];
  }));
  if (columns.name < 0 || (columns.email < 0 && columns.phone < 0)) throw new HttpError(400, 'Map a name and at least one phone or email column.');
  const seen = new Set(workspace.contacts.flatMap(row => [...row.phones, ...row.emails]));
  const outcomes = rows.map((row, index) => {
    const cell = key => (row[columns[key]] ?? '').trim().replace(/^'(?=[=+\-@])/, '');
    try {
      const contact = buildContact({
        name: cell('name'), phones: cell('phone').split('|'), emails: cell('email').split('|'), source: cell('source') || 'CSV import',
        stage: cell('stage') || undefined, kind: cell('type') || undefined, tags: cell('tags').split('|')
      }, null, workspace, actor);
      const ids = [...contact.phones, ...contact.emails];
      if (!ids.length) throw new HttpError(400, 'An email or phone number is required for import.');
      if (ids.some(value => seen.has(value))) return { row: index + 2, name: contact.name, status: 'duplicate' };
      for (const value of ids) seen.add(value);
      return { row: index + 2, name: contact.name, status: 'ready', contact };
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return { row: index + 2, status: 'invalid', reason: error.message };
    }
  });
  const contacts = outcomes.filter(row => row.status === 'ready').map(row => row.contact);
  if (data.commit === true && contacts.length) {
    workspace.contacts.push(...contacts);
    audit(workspace, actor, 'import', contacts.map(row => row.id));
  }
  return { header, rows: outcomes.map(({ contact, ...row }) => row), added: data.commit === true ? contacts.length : 0 };
}

export function bulkContacts(workspace, data, actor) {
  must(actor, 'contact.assign', undefined, 'Only an agency manager can bulk edit contacts.');
  if (!Array.isArray(data.ids) || !data.ids.length || data.ids.length > 50) throw new HttpError(400, 'Choose 1 to 50 contacts.');
  const ids = [...new Set(data.ids)];
  const contacts = ids.map(id => findContact(workspace, id));
  // Branch managers bulk edit their branch's contacts (and unowned ones) only.
  if (contacts.some(row => !can(actor, 'contact.assign', holdersOf.contact(row))) || (data.action === 'owner' && data.value && !can(actor, 'contact.assign', { members: [data.value] }))) {
    throw new HttpError(403, 'Only an agency manager can bulk edit these contacts.');
  }
  if (data.action === 'owner') requireUnlocked(workspace, actor, contacts.filter(row => row.ownerId !== data.value));
  if (contacts.some(row => row.archivedAt)) throw new HttpError(400, 'Choose active contacts.');
  if (data.action === 'stage' && !contactStages.includes(data.value)) throw new HttpError(400, 'Choose a contact stage.');
  if (data.action === 'owner' && data.value !== '' && !actor.memberIds.includes(data.value)) throw new HttpError(400, 'Choose an active agency member.');
  const tag = data.action === 'tag' ? text(data.value, 'tag', 35, true) : '';
  if (!['stage', 'owner', 'tag'].includes(data.action)) throw new HttpError(400, 'Choose a bulk action.');
  const at = new Date().toISOString();
  for (const contact of contacts) {
    if (data.action === 'stage') contact.stage = data.value;
    if (data.action === 'owner') contact.ownerId = data.value;
    if (tag && !contact.tags.includes(tag)) {
      if (contact.tags.length >= 24) throw new HttpError(409, 'At least one contact already has the maximum number of tags.');
      contact.tags.push(tag);
    }
    contact.updatedAt = at;
  }
  audit(workspace, actor, 'bulk-' + data.action, ids);
  return { updated: contacts.length };
}

// Excel reads "+27..." as a sum, and the guard against that shows as a stray apostrophe. With the code in brackets a
// number stays text and readable, and importing the file again reads it as the same number.
const spreadsheetPhone = value => value.replace(/^\+27(\d{2})(\d{3})(\d{4})$/, '(+27) $1 $2 $3').replace(/^\+/, '(+) ');

export function contactsCsv(rows) {
  return csvRows([['name', 'email', 'phone', 'stage', 'source', 'type', 'tags'],
    ...rows.map(row => [row.name, row.emails.join('|'), row.phones.map(spreadsheetPhone).join('|'), row.stage, row.source, row.kind, row.tags.join('|')])]);
}
