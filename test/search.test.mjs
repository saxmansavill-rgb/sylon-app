import assert from 'node:assert/strict';
import { test } from 'node:test';
import { phoneDigits, searcher, searchText, searchWords } from '../src/search.mjs';

const fields = row => [row.name, row.tags, row.count];

test('a search matches when every word starts a word of the record, ignoring case and accents', () => {
  const rows = [
    { id: 'a', name: 'Zoë Café-Owner', tags: ['Sea Point', 'buyer'] },
    { id: 'b', name: 'John Smith', tags: ['seller'] },
    { id: 'c', name: 'Johnny Appleseed', tags: [] }
  ];
  const find = query => rows.filter(searcher(query, 'people', fields)).map(row => row.id);
  assert.deepEqual(find('zoe cafe'), ['a']);
  assert.deepEqual(find('CAFÉ owner'), ['a']);
  assert.deepEqual(find('sea poi'), ['a']);
  assert.deepEqual(find('jo'), ['b', 'c']);
  assert.deepEqual(find('jo smi'), ['b']);
  assert.deepEqual(find('ohn'), [], 'only word starts match');
  assert.deepEqual(find('john seller'), ['b'], 'words may come from different fields');
  assert.deepEqual(find('   '), ['a', 'b', 'c'], 'an empty search keeps everything');
  assert.deepEqual(find('!!'), ['a', 'b', 'c']);
});

test('search words are folded, de-duplicated, capped and longest first', () => {
  assert.deepEqual(searchWords('  Ünit  unit 4B, Sea-Point '), ['point', 'unit', 'sea', '4b']);
  assert.equal(searchWords(Array.from({ length: 30 }, (_, index) => 'w' + index).join(' ')).length, 12);
  assert.deepEqual(searchWords(undefined), []);
});

test('searched text is kept for frozen records and rebuilt for others', () => {
  let reads = 0;
  const values = row => { reads++; return [row.name]; };
  const frozen = Object.freeze({ id: 'f', name: 'Frozen Record' });
  assert.equal(searchText(frozen, 'counted', values), ' frozen record');
  assert.equal(searchText(frozen, 'counted', values), ' frozen record');
  assert.equal(reads, 1);
  const open = { id: 'o', name: 'Open Record' };
  searchText(open, 'counted', values);
  open.name = 'Changed';
  assert.equal(searchText(open, 'counted', values), ' changed');
  assert.equal(reads, 3);
});

test('phone-like searches give their digits', () => {
  assert.equal(phoneDigits('082 123 4567'), '0821234567');
  assert.equal(phoneDigits('+27 (82) 123'), '2782123');
  assert.equal(phoneDigits('12'), '');
  assert.equal(phoneDigits('flat 12b'), '');
});
