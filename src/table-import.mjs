// Reading a spreadsheet that someone saved or pasted, for the contact and listing imports (docs/importing.md). The file
// is treated as hostile: size, rows, columns and cells are limited, and nothing in it is ever run or fetched.
import { HttpError } from './listing-details.mjs';
import { csvRows } from './history.mjs';

export const maxRows = 2000;
export const maxTextLength = 2_000_000;
export const maxImportBody = 5_000_000;
const maxColumns = 200;
const maxCell = 20_000;
const rowsPerTurn = 250;

// Lets other requests run: the server is shared.
export const turn = () => new Promise(resolve => setImmediate(resolve));

const tooManyRows = () => new HttpError(400, 'Import up to 2 000 rows at a time. Split the file and import the parts one by one.');
const tooManyColumns = () => new HttpError(400, 'This file has too many columns. Keep up to ' + maxColumns + '.');

// The closing quote of a cell that starts at `open`, or -1 when the quote is only part of the text. It closes only
// where a delimiter or the end of the line follows, so a stray quote never swallows the rows below it.
function closingQuote(source, open, delimiter) {
  for (let index = open + 1; index < source.length; index++) {
    if (source[index] !== '"') continue;
    if (source[index + 1] === '"') { index++; continue; }
    let after = index + 1;
    while (source[after] === ' ') after++;
    const next = source[after];
    return next === undefined || next === delimiter || next === '\r' || next === '\n' ? index : -1;
  }
  return -1;
}

// The records of the text one at a time, blank ones included, so that row numbers match the spreadsheet's.
function* records(source, delimiter) {
  let row = [], index = 0;
  while (index < source.length) {
    let value, end = -1;
    if (source[index] === '"') end = closingQuote(source, index, delimiter);
    if (end >= 0) {
      value = source.slice(index + 1, end).replaceAll('""', '"');
      index = end + 1;
      while (source[index] === ' ' && delimiter !== ' ') index++;
    } else {
      let stop = index;
      while (stop < source.length && source[stop] !== delimiter && source[stop] !== '\r' && source[stop] !== '\n') stop++;
      value = source.slice(index, stop);
      index = stop;
    }
    if (row.length >= 2000) throw tooManyColumns();
    row.push(value);
    if (source[index] === delimiter) {
      index++;
      if (index === source.length) row.push('');
      continue;
    }
    if (source[index] === '\r' && source[index + 1] === '\n') index++;
    index++;
    yield row;
    row = [];
  }
  if (row.length) yield row;
}

// Tab (cells copied from a spreadsheet), semicolon (Excel where the decimal mark is a comma) or comma.
function delimiterOf(source) {
  let first = '';
  for (let start = 0; start < source.length;) {
    let end = start;
    let quoted = false;
    while (end < source.length && (quoted || (source[end] !== '\n' && source[end] !== '\r'))) {
      if (source[end] === '"') quoted = !quoted;
      end++;
    }
    first = source.slice(start, end);
    if (first.trim()) break;
    start = end + 1;
  }
  const outside = first.replace(/"[^"]*"/g, '');
  const count = mark => outside.split(mark).length - 1;
  if (count('\t')) return '\t';
  return count(';') > count(',') ? ';' : ',';
}

// Text as it may be kept: no control characters, and the guard Sylon's own exports put before = + - @ taken off again.
const cleanCell = value => value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
  .trim().replace(/^'(?=[=+\-@])/, '');

const columnName = index => {
  let name = '';
  for (let value = index + 1; value; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + (value - 1) % 26) + name;
  return 'Column ' + name;
};

// { delimiter, headings, header, rows: [{ line, cells, long }] }. `isData(cells)` recognises a first row that is already a
// record, so that pasting without the headings does not lose it.
export async function readTable(text, isData) {
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'Choose a file or paste some rows first.');
  if (text.length > maxTextLength) throw new HttpError(413, 'This file is too large. Import up to 2 000 rows, about 2 MB, at a time.');
  if (text.includes('\u0000')) throw new HttpError(400, 'This is not a text file. In your spreadsheet, save it as CSV and choose that file.');
  let source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let line = 0;
  // Excel's own hint for the delimiter.
  const hint = source.match(/^sep=(.)\r?\n/i);
  if (hint) { source = source.slice(hint[0].length); line = 1; }
  const delimiter = hint && ',;\t'.includes(hint[1]) ? hint[1] : delimiterOf(source);
  let header, headings = true, seen = 0;
  const rows = [];
  for (const raw of records(source, delimiter)) {
    line++;
    if (++seen % rowsPerTurn === 0) await turn();
    let long = false;
    const cells = raw.map(value => {
      if (value.length > maxCell) long = true;
      return cleanCell(value.length > maxCell ? value.slice(0, maxCell) : value);
    });
    while (cells.length && !cells.at(-1)) cells.pop();
    if (!cells.length) continue;
    if (cells.length > maxColumns) throw tooManyColumns();
    if (!header) {
      headings = !isData?.(cells);
      header = headings ? cells.map(name => name.slice(0, 60)) : cells.map((_, index) => columnName(index));
      if (headings) continue;
    }
    if (rows.length >= maxRows) throw tooManyRows();
    rows.push({ line, cells, long });
  }
  if (!rows.length) throw new HttpError(400, 'There are no rows under the headings.');
  // Without headings, a later row can be wider than the first.
  if (!headings) for (let index = header.length; index < Math.max(...rows.map(row => row.cells.length)); index++) header.push(columnName(index));
  return { delimiter, headings, header, rows };
}

export const headingKey = value => value.toLowerCase().replace(/[^a-z0-9]/g, '');

// Which column holds each field: -1 for none. A heading is matched by the common names for it, in order of preference,
// and a column is used once. `chosen` is what the person picked instead.
export function matchColumns(header, fields, chosen) {
  const keys = header.map(headingKey);
  const columns = {};
  const used = new Set();
  for (const { key } of fields) {
    const value = chosen?.[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < -1 || value >= header.length) throw new HttpError(400, 'Choose columns from the file.');
    columns[key] = value;
    used.add(value);
  }
  for (const { key, names, also } of fields) {
    if (columns[key] !== undefined) continue;
    let found = -1;
    for (const name of [...names, ...also ?? []]) {
      found = keys.findIndex((value, index) => value === name && !used.has(index));
      if (found >= 0) break;
    }
    columns[key] = found;
    if (found >= 0) used.add(found);
  }
  return columns;
}

export const cellOf = (row, columns, key) => row.cells[columns[key]] ?? '';

// What the page needs to show the column matching.
export function inspection(table, fields, chosen) {
  return { header: table.header, headings: table.headings, rowCount: table.rows.length,
    sample: table.header.map((_, index) => (table.rows.find(row => row.cells[index])?.cells[index] ?? '').slice(0, 40)),
    fields: fields.map(({ key, label }) => ({ key, label })), columns: matchColumns(table.header, fields, chosen) };
}

// The rows that could not be read, as they were, with the reason, to correct and import again.
export function fixFile(table, outcomes) {
  const bad = new Map(outcomes.filter(row => row.status === 'invalid').map(row => [row.row, row.reason]));
  if (!bad.size) return '';
  const keep = table.header.map((name, index) => [name, index]).filter(([name]) => headingKey(name) !== 'problem');
  return csvRows([[...keep.map(([name]) => name), 'Problem'],
    ...table.rows.filter(row => bad.has(row.line)).map(row => [...keep.map(([, index]) => row.cells[index] ?? ''), bad.get(row.line)])],
    table.delimiter === ';' ? ';' : ',');
}

export const tally = rows => rows.reduce((counts, row) => ({ ...counts, [row.status]: counts[row.status] + 1 }),
  { ready: 0, duplicate: 0, invalid: 0 });

export const short = value => value.length > 40 ? value.slice(0, 40) + '…' : value;
