// Contacts from a spreadsheet or another system (docs/importing.md). Nothing is saved until the person confirms, and a
// phone number or email address already in Sylon is never added twice.
import { HttpError } from './listing-details.mjs';
import { audit, buildContact, contactStages, contactTypes, normalizeEmail, normalizePhone } from './contacts.mjs';
import { isListed } from './marketing.mjs';
import { must } from './permissions.mjs';
import { cellOf, fixFile, headingKey, inspection, matchColumns, readTable, short, tally } from './table-import.mjs';

export const contactFields = [
  { key: 'name', label: 'Full name', names: ['name', 'fullname', 'contactname', 'clientname', 'displayname', 'client', 'contact', 'fileas'] },
  { key: 'firstName', label: 'First name', names: ['firstname', 'givenname', 'forename', 'first'] },
  { key: 'surname', label: 'Surname', names: ['surname', 'lastname', 'familyname', 'last'] },
  { key: 'phone', label: 'Phone', names: ['cell', 'mobile', 'cellphone', 'cellnumber', 'cellno', 'mobilenumber', 'mobilephone', 'mobileno',
    'phone', 'phonenumber', 'phoneno', 'tel', 'telephone', 'contactnumber', 'contactno', 'whatsapp', 'whatsappnumber', 'number', 'msisdn', 'phone1value'] },
  { key: 'phone2', label: 'Second phone', names: ['phone2', 'tel2', 'cell2', 'phone2value', 'worktel', 'workphone', 'businessphone',
    'hometel', 'homephone', 'otherphone', 'alternativenumber', 'alternatenumber', 'landline', 'worknumber', 'homenumber'],
    also: ['phone', 'phonenumber', 'tel', 'telephone', 'contactnumber', 'whatsapp', 'mobile', 'cell'] },
  { key: 'email', label: 'Email', names: ['email', 'emailaddress', 'mail', 'email1value', 'emailaddress1', 'email1'] },
  { key: 'type', label: 'Type', names: ['type', 'contacttype', 'clienttype', 'category'] },
  { key: 'stage', label: 'Stage', names: ['stage'] },
  { key: 'source', label: 'Source', names: ['source', 'leadsource'] },
  { key: 'tags', label: 'Tags', names: ['tags', 'tag', 'labels'] },
  { key: 'notes', label: 'Notes', names: ['notes', 'note', 'comments', 'comment', 'remarks'] }
];
const mapHint = 'Match a name column and at least one phone or email column.';

const looksLikeData = cells => cells.some(cell => cell.length <= 254 && (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cell) || /^\+?\d[\d ().-]{7,30}$/.test(cell)));

export async function readContactFile(data) {
  const table = await readTable(data.csv, looksLikeData);
  return { table, columns: matchColumns(table.header, contactFields, data.columns) };
}
export const inspectContacts = ({ table }, data) => inspection(table, contactFields, data.columns);

const empty = /^(n\/?a|none|nil|null|-+|\?+|\.+)$/i;
const separators = /\s*(?::::|[\/;|,\n]|\bor\b)\s*/i;

// Every number in a cell, or the reason one of them cannot be read. Never a guess at a country.
export function readPhones(cell) {
  const phones = [], changes = [];
  if (/^\d([.,]\d+)?e\+?\d+$/i.test(cell)) {
    return { phones, changes, problem: 'The spreadsheet turned this number into ' + short(cell) + '. Format the column as text and save it again.' };
  }
  if (cell.length > 400) return { phones, changes, problem: 'The phone cell is too long.' };
  for (const piece of cell.split(separators)) {
    if (!piece || empty.test(piece)) continue;
    const digits = piece.replace(/[\s().-]/g, '');
    let number;
    try { number = normalizePhone(piece); } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return { phones, changes, problem: '“' + short(piece) + '” is not a phone number.' };
    }
    // Without a 0 or a country code, only a mobile that lost its 0 (or a full 27 number) says where it is.
    if (!/^(\+|0)/.test(digits) && !/^[678]\d{8}$/.test(digits) && digits.length < 10) {
      return { phones, changes, problem: '“' + short(piece) + '” has no area code or country code.' };
    }
    if (number !== digits) changes.push({ from: short(piece), to: number, restored: /^[678]\d{8}$/.test(digits) });
    phones.push(number);
  }
  return { phones, changes };
}

function readEmails(cell) {
  const emails = [];
  if (cell.length > 2000) return { emails, problem: 'The email cell is too long.' };
  for (const piece of cell.split(/\s*(?::::|[;,|\/\s])\s*/)) {
    const value = piece.replace(/^mailto:/i, '').replace(/^<|>$/g, '');
    if (!value || empty.test(value)) continue;
    try { emails.push(normalizeEmail(value)); } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return { emails, problem: '“' + short(value) + '” is not an email address.' };
    }
  }
  return { emails };
}

function oneOf(value, choices, label) {
  if (!value) return undefined;
  const found = choices.find(choice => headingKey(choice) === headingKey(value));
  if (!found) throw new HttpError(400, label + ' “' + short(value) + '” is not one of ' + choices.join(', ') + '.');
  return found;
}

// Works out what each row becomes. With `commit`, adds the ready ones to the workspace given.
export function importContacts(workspace, { table, columns }, data, actor) {
  must(actor, 'contact.import', undefined, 'Only an agency manager can import contacts.');
  if (columns.name < 0 && columns.firstName < 0 && columns.surname < 0) throw new HttpError(400, mapHint);
  if (columns.phone < 0 && columns.phone2 < 0 && columns.email < 0) throw new HttpError(400, mapHint);
  const known = new Set(workspace.contacts.flatMap(row => [...row.phones, ...row.emails]));
  const inFile = new Map();
  const contacts = [];
  let doNotContact = 0;
  const rows = table.rows.map(row => {
    const cell = key => cellOf(row, columns, key);
    const name = (cell('name') || [cell('firstName'), cell('surname')].filter(Boolean).join(' ')).replace(/\s+/g, ' ');
    const outcome = { row: row.line, name: short(name) };
    const invalid = reason => ({ ...outcome, status: 'invalid', reason });
    if (row.long) return invalid('A cell in this row is longer than 20 000 characters.');
    if (!name) return invalid('There is no name.');
    const first = readPhones(cell('phone'));
    const second = readPhones(cell('phone2'));
    const email = readEmails(cell('email'));
    const problem = first.problem ?? second.problem ?? email.problem;
    if (problem) return invalid(problem);
    const phones = [...new Set([...first.phones, ...second.phones])];
    const reach = [...phones, ...email.emails];
    if (!reach.length) return invalid('There is no phone number or email address.');
    let contact;
    try {
      contact = buildContact({
        name, phones, emails: email.emails, source: cell('source') || 'Imported',
        stage: oneOf(cell('stage'), contactStages, 'Stage'), kind: oneOf(cell('type'), contactTypes, 'Type'),
        tags: cell('tags').split(/[|;,]/).map(tag => tag.trim()), notes: cell('notes')
      }, null, workspace, actor);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return invalid(error.message);
    }
    if (reach.some(value => known.has(value))) return { ...outcome, status: 'duplicate', reason: 'Already in Sylon.' };
    const earlier = reach.map(value => inFile.get(value)).find(Boolean);
    if (earlier) return { ...outcome, status: 'duplicate', reason: 'Same phone or email as row ' + earlier + '.' };
    for (const value of reach) inFile.set(value, row.line);
    contacts.push(contact);
    if (reach.some(value => isListed(workspace, value))) { outcome.doNotContact = true; doNotContact++; }
    return { ...outcome, status: 'ready', changes: [...first.changes, ...second.changes] };
  });
  const commit = data.commit === true;
  if (commit && contacts.length) {
    workspace.contacts.push(...contacts);
    audit(workspace, actor, 'import', contacts.map(row => row.id));
  }
  return { header: table.header, rows, counts: tally(rows), doNotContact, fix: fixFile(table, rows), added: commit ? contacts.length : 0 };
}
