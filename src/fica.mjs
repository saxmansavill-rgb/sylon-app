// The FICA file on a contact (docs/fica-file.md): a record of what the agency checked, who checked it and when. It is
// private. Nothing here goes into activity, notifications, reminders, search, the workspace export or the assistant;
// only the contact's agent, their managers within reach and read-only members can open it, and opening it is recorded.
import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { byId } from './record-index.mjs';
import { localDay, validDate } from './overview.mjs';
import { clean } from './work.mjs';
import { attachmentsFor } from './attachments.mjs';
import { canSeeRecord, featureSettings, findRecord, saveFeatureSettings } from './feature-registry.mjs';
import { can, holdersOf } from './permissions.mjs';

export const name = 'fica';
export const permissions = {
  //                principal admin  branch  team    agent  read-only
  'fica.view':      'agency  agency  branch  team    own    agency',
  'fica.edit':      'agency  agency  branch  team    own    -',
  // The CSV index of all files, for managers.
  'fica.index':     'agency  agency  branch  team    -      agency',
  'fica.checklist': 'agency  agency  -       -       -      -'
};
// An unassigned contact's file is for managers, not for whoever gets there first.
export const attachments = {
  fica: { records: ['contact'], view: 'fica.view', edit: 'fica.edit', sensitive: true, holders: (_state, record) => holdersOf.work(record) }
};

export const types = { person: 'Person', entity: 'Company or trust' };
const risks = ['', 'Low', 'Medium', 'High'];
const item = (id, label) => ({ id, label });
// A starting point each agency edits.
export const defaultChecklist = {
  person: [item('identity', 'Identity document'), item('address', 'Proof of address'), item('funds', 'Source of funds'), item('sanctions', 'Sanctions list checked')],
  entity: [item('registration', 'Company or trust registration documents'), item('identity', 'Identity documents of the people acting for it'),
    item('address', 'Proof of address'), item('funds', 'Source of funds'), item('owners', 'Beneficial owners'), item('sanctions', 'Sanctions list checked')]
};
export const disclaimer = 'This is a record of what the agency checked. It does not say that the checks were enough.';

// Taking over an unassigned contact would open its file, so only those who can open it already may assign or merge it.
export function ownerLock(state, actor, contact) {
  if (contact.ownerId || can(actor, 'fica.view', holdersOf.work(contact))) return '';
  if (!fileOf(state, contact.id) && !attachmentsFor(state, 'contact', contact.id, name).length) return '';
  return contact.name + ' is unassigned and has a FICA file. Ask the principal or an admin to assign or merge it.';
}

export function normalize(state) {
  state.ficaFiles ??= [];
  state.ficaAudit ??= [];
}

export const checklist = state => ({ ...defaultChecklist, ...featureSettings(state, name).checklist });
const fileOf = (state, contactId) => (state.ficaFiles ?? []).find(row => row.id === contactId);
const blankEntry = ({ id, label }) => ({ id, label, done: false, date: '', by: '', at: '', note: '', files: [] });
const used = entry => Boolean(entry.done || entry.date || entry.note || entry.files.length);

// The items of one file: the agency's list for its type, with what has been recorded, then anything recorded under an
// item the list no longer has. A checked file keeps the list it was checked against.
function itemsOf(state, file) {
  const entries = new Map((file?.items ?? []).map(row => [row.id, row]));
  if (file?.checked) return file.items;
  const listed = checklist(state)[file?.type ?? 'person'].map(row => ({ ...blankEntry(row), ...entries.get(row.id), label: row.label }));
  const ids = new Set(listed.map(row => row.id));
  return [...listed, ...[...entries.values()].filter(row => !ids.has(row.id) && used(row))];
}

// Checked, unless a file it was checked with has since been removed.
function statusOf(state, file) {
  if (!file) return 'not-started';
  if (file.checked) {
    const held = new Set(attachmentsFor(state, 'contact', file.id, name).map(row => row.id));
    return file.checked.files.every(id => held.has(id)) ? 'checked' : 'in-progress';
  }
  return file.items.some(used) || file.risk || file.history.some(row => row.reopened) ? 'in-progress' : 'not-started';
}
export const statusLabels = { 'not-started': 'Not started', 'in-progress': 'In progress', checked: 'Checked' };

export function keepUntil(ended) {
  if (!validDate(ended)) return '';
  const [year, month, day] = ended.split('-').map(Number);
  const last = new Date(Date.UTC(year + 5, month, 0)).getUTCDate();
  return new Date(Date.UTC(year + 5, month - 1, Math.min(day, last))).toISOString().slice(0, 10);
}

const nameOf = (actor, id) => !id ? '' : actor.members.find(row => row.id === id)?.name ?? (id === actor.id ? 'You' : 'A former member');

// The contact, when this person may see its file. A contact out of sight and a file out of reach say nothing else.
function open(state, actor, contactId, action = 'fica.view') {
  const found = findRecord(state, actor, 'contact', contactId);
  if (!canSeeRecord(actor, found)) throw new HttpError(404, 'Contact not found.');
  if (!can(actor, 'fica.view', holdersOf.work(found.record))) throw new HttpError(403, 'Only this contact\'s agent and their managers can open the FICA file.');
  if (action !== 'fica.view' && !can(actor, action, holdersOf.work(found.record))) throw new HttpError(403, 'You can view this FICA file but not change it.');
  return found.record;
}

export function fileView(state, actor, contact) {
  const file = fileOf(state, contact.id);
  const held = attachmentsFor(state, 'contact', contact.id, name);
  const files = new Map(held.map(row => [row.id, { id: row.id, name: row.name, addedByName: nameOf(actor, row.addedBy), addedAt: row.addedAt }]));
  const linked = new Set();
  const items = itemsOf(state, file).map(entry => ({
    id: entry.id, label: entry.label, done: entry.done, date: entry.date, note: entry.note, byName: nameOf(actor, entry.by), at: entry.at,
    files: entry.files.filter(id => files.has(id)).map(id => (linked.add(id), files.get(id)))
  }));
  const status = statusOf(state, file);
  return {
    contactId: contact.id, contactName: contact.name, agentName: nameOf(actor, contact.ownerId) || (actor.agency ? 'Unassigned' : nameOf(actor, actor.id)),
    type: file?.type ?? (/\b(pty|ltd|cc|trust|inc|npc)\b/i.test(contact.name) ? 'entity' : 'person'),
    status, risk: file?.risk ?? '', riskReason: file?.riskReason ?? '', ended: file?.ended ?? '', keepUntil: keepUntil(file?.ended),
    checked: status === 'checked' ? { date: file.checked.date, at: file.checked.at, byName: nameOf(actor, file.checked.by), outstanding: file.checked.outstanding } : null,
    fileRemoved: Boolean(file?.checked) && status !== 'checked',
    items, otherFiles: held.filter(row => !linked.has(row.id)).map(row => files.get(row.id)),
    history: (file?.history ?? []).map(row => ({ at: row.at, text: row.text, byName: nameOf(actor, row.by), was: row.was })).reverse(),
    disclaimer
  };
}

function audit(state, actor, action, contactIds) {
  const at = new Date().toISOString();
  state.ficaAudit.push(...contactIds.map(contactId => ({ id: randomUUID(), contactId, actorId: actor.id, action, at })));
}

function record(file, actor, text, extra) {
  file.history = [...file.history, { at: new Date().toISOString(), by: actor.id, text, ...extra }].slice(-500);
}

// Runs a change on a copy of the file (made on first use), saving it only when something changed.
function edit(state, contact, actor, apply) {
  const saved = fileOf(state, contact.id);
  const type = fileView(state, actor, contact).type;
  const file = saved ? JSON.parse(JSON.stringify(saved)) : { id: contact.id, type, items: [], risk: '', riskReason: '', ended: '', checked: null, history: [] };
  const wasChecked = statusOf(state, saved) === 'checked';
  const reopen = () => {
    if (!file.checked) return;
    const { by, date, outstanding } = file.checked;
    file.checked = null;
    record(file, actor, wasChecked ? 'Reopened after being checked' : 'Reopened', { reopened: true, was: { checkedOn: date, checkedBy: nameOf(actor, by), outstanding } });
  };
  if (apply(file, reopen) === false) return false;
  if (saved) state.ficaFiles[state.ficaFiles.findIndex(row => row.id === contact.id)] = file;
  else state.ficaFiles.push(file);
}

function saveDetails(state, contact, actor, data) {
  return edit(state, contact, actor, (file, reopen) => {
    let changed = false;
    if (data.type !== undefined && data.type !== file.type) {
      if (!Object.hasOwn(types, data.type)) throw new HttpError(400, 'Choose a person, or a company or trust.');
      reopen();
      file.type = data.type;
      record(file, actor, 'Set as ' + types[data.type].toLowerCase());
      changed = true;
    }
    if (data.risk !== undefined || data.riskReason !== undefined) {
      const risk = data.risk ?? file.risk;
      if (!risks.includes(risk)) throw new HttpError(400, 'Choose Low, Medium or High.');
      const reason = data.riskReason === undefined ? file.riskReason : clean(data.riskReason, 'a reason', 500);
      if (risk !== file.risk || reason !== file.riskReason) {
        reopen();
        record(file, actor, risk !== file.risk ? 'Risk rating ' + (risk || 'cleared') : 'Reason for the rating changed', { was: { risk: file.risk, reason: file.riskReason } });
        Object.assign(file, { risk, riskReason: reason });
        changed = true;
      }
    }
    // When the relationship ended is shown with a date to keep the file until. It does not reopen anything.
    if (data.ended !== undefined && data.ended !== file.ended) {
      if (data.ended && (!validDate(data.ended) || data.ended > localDay())) throw new HttpError(400, 'Choose the day the relationship ended, today or earlier.');
      record(file, actor, data.ended ? 'Relationship ended ' + data.ended : 'Relationship end date cleared', { was: { ended: file.ended } });
      file.ended = data.ended;
      changed = true;
    }
    return changed;
  });
}

function saveItem(state, contact, actor, data) {
  const held = new Set(attachmentsFor(state, 'contact', contact.id, name).map(row => row.id));
  return edit(state, contact, actor, (file, reopen) => {
    const items = itemsOf(state, file);
    const current = items.find(row => row.id === data.itemId);
    if (!current) throw new HttpError(404, 'That checklist item could not be found.');
    const next = { ...current, files: [...current.files] };
    const changes = [];
    if (data.done !== undefined) {
      if (typeof data.done !== 'boolean') throw new HttpError(400, 'Choose done or not done.');
      if (data.done !== current.done) changes.push(data.done ? 'marked done' : 'marked not done');
      next.done = data.done;
      if (data.done && !current.done && data.date === undefined && !current.date) next.date = localDay();
      if (!data.done && current.done && data.date === undefined) next.date = '';
    }
    if (data.date !== undefined) {
      if (data.date && (!validDate(data.date) || data.date > localDay())) throw new HttpError(400, 'Choose the day it was checked, today or earlier.');
      if (data.date !== current.date) changes.push('date changed');
      next.date = data.date;
    }
    if (data.note !== undefined) {
      next.note = clean(data.note, 'a note', 1000);
      if (next.note !== current.note) changes.push('note changed');
    }
    if (data.addFile !== undefined) {
      if (!held.has(data.addFile)) throw new HttpError(404, 'Attachment not found.');
      if (!next.files.includes(data.addFile)) { next.files.push(data.addFile); changes.push('file attached'); }
    }
    if (data.removeFile !== undefined && next.files.includes(data.removeFile)) {
      next.files = next.files.filter(id => id !== data.removeFile);
      changes.push('file removed');
    }
    if (!changes.length) return false;
    Object.assign(next, { by: actor.id, at: new Date().toISOString() });
    reopen();
    const stored = new Map((file.items.length ? file.items : items).map(row => [row.id, row]));
    stored.set(next.id, next);
    file.items = [...stored.values()];
    record(file, actor, current.label + ': ' + changes.join(', '), { was: { done: current.done, date: current.date, note: current.note } });
  });
}

// Records who checked the file and when. Items not done are allowed, counted and kept.
function markChecked(state, contact, actor) {
  const items = itemsOf(state, fileOf(state, contact.id));
  const held = new Set(attachmentsFor(state, 'contact', contact.id, name).map(row => row.id));
  return edit(state, contact, actor, file => {
    if (statusOf(state, fileOf(state, contact.id)) === 'checked') return false;
    file.items = (file.checked ? itemsOf(state, { ...file, checked: null }) : items).map(row => ({ ...row, files: row.files.filter(id => held.has(id)) }));
    const outstanding = file.items.filter(row => !row.done).length;
    file.checked = { by: actor.id, at: new Date().toISOString(), date: localDay(), outstanding, files: file.items.flatMap(row => row.files) };
    record(file, actor, outstanding ? 'Marked checked with ' + outstanding + (outstanding === 1 ? ' item' : ' items') + ' not done' : 'Marked checked');
  });
}

function unmarkChecked(state, contact, actor) {
  return edit(state, contact, actor, (file, reopen) => {
    if (!file.checked) return false;
    reopen();
  });
}

export function recordChanged(state, { recordType, recordId, reason, into, actor }) {
  if (recordType !== 'contact' || (reason !== 'merge' && reason !== 'delete')) return;
  const file = fileOf(state, recordId);
  if (reason === 'merge') for (const row of state.ficaAudit) if (row.contactId === recordId) row.contactId = into;
  if (!file) return;
  const kept = reason === 'merge' && fileOf(state, into);
  state.ficaFiles = state.ficaFiles.filter(row => row.id !== recordId && row.id !== into);
  if (reason === 'delete') return;
  const moved = JSON.parse(JSON.stringify(file));
  if (!kept) return void state.ficaFiles.push({ ...moved, id: into });
  // Two files become one: everything recorded is kept, and it needs checking again.
  const next = JSON.parse(JSON.stringify(kept));
  const items = new Map(next.items.map(row => [row.id, row]));
  for (const row of moved.items) {
    const mine = items.get(row.id);
    if (!mine || !used(mine)) items.set(row.id, row);
    else if (used(row)) Object.assign(mine, { files: [...mine.files, ...row.files], note: [mine.note, row.note].filter(Boolean).join('\n').slice(0, 1000),
      done: mine.done || row.done, date: mine.date || row.date });
  }
  Object.assign(next, { items: [...items.values()], checked: null, risk: next.risk || moved.risk, riskReason: next.riskReason || moved.riskReason,
    history: [...next.history, ...moved.history].sort((a, b) => a.at.localeCompare(b.at)).slice(-499) });
  record(next, actor, 'Joined with the file of a merged contact', { reopened: true });
  state.ficaFiles.push(next);
}

// ---- All files within reach ----

const dayOf = at => localDay(new Date(at));
function range(query) {
  const from = query.get('from') ?? '', to = query.get('to') ?? '';
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) throw new HttpError(400, 'Choose a valid date range.');
  return { from, to };
}

// Files with something recorded in the range (all of them without one) that this person may open.
function filesFor(state, actor, { from, to }) {
  const contacts = byId(state.contacts);
  const within = day => day && (!from || day >= from) && (!to || day <= to);
  return state.ficaFiles.flatMap(file => {
    const contact = contacts.get(file.id);
    if (!contact || contact.mergedInto || !can(actor, 'fica.view', holdersOf.work(contact))) return [];
    if ((from || to) && ![...file.history.map(row => dayOf(row.at)), ...file.items.map(row => row.date), file.checked?.date].some(within)) return [];
    return [fileView(state, actor, contact)];
  }).sort((a, b) => a.contactName.localeCompare(b.contactName));
}

// On paper "You" means nothing: someone working alone is named as the agent.
const forPaper = actor => actor.agency ? actor : { ...actor, members: [{ id: actor.id, name: 'The agent' }] };

const attachedNames = view => [...view.items.flatMap(row => row.files), ...view.otherFiles].map(row => row.name);

export async function http({ method, parts, query, actor, snapshot, update, input, reply, csv }) {
  const [area, id, action] = parts;
  if (area === 'contact' && id) {
    const current = () => {
      const state = snapshot();
      const contact = open(state, actor, id);
      return { ...fileView(state, actor, contact), canEdit: can(actor, 'fica.edit', holdersOf.work(contact)) };
    };
    if (method === 'GET' && !action) {
      const view = current();
      if (fileOf(snapshot(), id)) await update((state, person) => { open(state, person, id); audit(state, person, 'opened', [id]); });
      return reply({ ...view, opened: openedBy(snapshot(), actor, id) });
    }
    const save = async apply => {
      await update((state, person) => {
        const contact = open(state, person, id, 'fica.edit');
        if (contact.mergedInto) throw new HttpError(409, 'This contact was merged into another record.');
        return apply(state, contact, person);
      });
      return reply({ ...current(), opened: openedBy(snapshot(), actor, id) });
    };
    if (method === 'PUT' && (!action || action === 'item')) {
      const data = await input();
      return save((state, contact, person) => (action ? saveItem : saveDetails)(state, contact, person, data));
    }
    if (method === 'POST' && action === 'check') return save(markChecked);
    if (method === 'POST' && action === 'uncheck') return save(unmarkChecked);
    return;
  }

  if (!can(actor, 'fica.view')) throw new HttpError(403, 'You do not have access to FICA files.');
  if (area === 'files' && method === 'GET') {
    const rows = filesFor(snapshot(), actor, range(query));
    return reply({ canIndex: can(actor, 'fica.index'), canChecklist: can(actor, 'fica.checklist'),
      rows: rows.map(({ contactId, contactName, agentName, status, risk, checked }) => ({ contactId, contactName, agentName, status, risk, checkedOn: checked?.date ?? '' })) });
  }

  // The inspection pack: one contact's file, or every file in reach with something recorded in the dates.
  if (area === 'pack' && method === 'GET') {
    const contactId = query.get('contact');
    const dates = range(query);
    let files;
    await update((state, person) => {
      files = contactId ? [fileView(state, forPaper(person), open(state, person, contactId))] : filesFor(state, forPaper(person), dates);
      if (!files.length) return false;
      audit(state, person, 'pack', files.map(row => row.contactId));
    });
    return reply({ ...dates, madeByName: nameOf(forPaper(actor), actor.id), madeAt: new Date().toISOString(), disclaimer, files });
  }

  if (area === 'index.csv' && method === 'GET') {
    if (!can(actor, 'fica.index')) throw new HttpError(403, 'Only a manager can download the list of FICA files.');
    const dates = range(query);
    let files;
    await update((state, person) => {
      // A manager's list covers the people within their reach, as for every other file.
      files = filesFor(state, forPaper(person), dates).filter(row => can(person, 'fica.index', holdersOf.work(byId(state.contacts).get(row.contactId))));
      if (!files.length) return false;
      audit(state, person, 'index', files.map(row => row.contactId));
    });
    return csv('fica-file-index.csv', [
      ['contact', 'type', 'agent', 'status', 'checked_on', 'checked_by', 'risk', 'risk_reason', 'items_done', 'items', 'not_done', 'attachments', 'relationship_ended', 'keep_until'],
      ...files.map(row => [row.contactName, types[row.type], row.agentName, statusLabels[row.status], row.checked?.date, row.checked?.byName, row.risk, row.riskReason,
        row.items.filter(entry => entry.done).length, row.items.length, row.items.filter(entry => !entry.done).map(entry => entry.label).join('; '),
        attachedNames(row).join('; '), row.ended, row.keepUntil])
    ]);
  }

  if (area === 'checklist') {
    if (!can(actor, 'fica.checklist')) throw new HttpError(403, 'Only the principal or an admin can change the checklist.');
    if (method === 'GET') return reply(checklist(snapshot()));
    if (method !== 'PUT') return;
    const data = await input();
    await update((state, person) => {
      if (!can(person, 'fica.checklist')) throw new HttpError(403, 'Only the principal or an admin can change the checklist.');
      const before = checklist(state);
      const next = {};
      for (const type of Object.keys(types)) {
        const labels = data[type];
        if (!Array.isArray(labels) || !labels.length || labels.length > 20) throw new HttpError(400, 'Give each list 1 to 20 items.');
        const known = new Map([...before[type], ...defaultChecklist[type]].map(row => [row.label.toLowerCase(), row.id]));
        const seen = new Set();
        next[type] = labels.map(label => {
          const text = clean(label, 'an item', 80, true);
          let itemId = known.get(text.toLowerCase());
          if (!itemId || seen.has(itemId)) itemId = randomUUID();
          seen.add(itemId);
          return { id: itemId, label: text };
        });
      }
      saveFeatureSettings(state, name, { checklist: next });
    });
    return reply(checklist(snapshot()));
  }
}

// Who has opened this file, newest first.
function openedBy(state, actor, contactId) {
  return state.ficaAudit.filter(row => row.contactId === contactId).slice(-20).reverse()
    .map(row => ({ action: row.action, at: row.at, byName: nameOf(actor, row.actorId) }));
}
