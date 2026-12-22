// The Mandates page is sent a page at a time, to managers only.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/features.mjs';
import { http } from '../src/mandates.mjs';

const listings = Array.from({ length: 130 }, (_, i) => ({ id: 'l' + i, title: 'Fictional ' + String(i).padStart(3, '0'), area: 'Gardens', price: 1, status: 'Active', ownerId: 'amy' }));
const state = { listings, mandates: [{ id: 'l0', expiry: '2000-01-02', carriedOn: [] }], attachments: [] };
const person = (id, role) => ({ id, role, agency: true, memberIds: [id], teamIds: [], teamMates: new Set(), members: [], teams: [] });
const manager = person('pat', 'principal');
const ask = async (query, actor = manager) => {
  let answer;
  await http({ method: 'GET', parts: [], query: new URLSearchParams(query), actor, snapshot: () => state, reply: data => { answer = data; } });
  return answer;
};

test('the first page of each list, with how many there are in all', async () => {
  const list = await ask('');
  assert.equal(list.missing.length, 100);
  assert.equal(list.totals.missing, 130);
  assert.deepEqual([list.expired.length, list.totals.expired, list.expiring.length, list.totals.expiring], [1, 1, 0, 0]);
});

test('asking for more gives more of that list only, within limits', async () => {
  assert.equal((await ask('missing=200')).missing.length, 130);
  assert.equal((await ask('missing=1000000')).missing.length, 130);
  assert.equal((await ask('expired=200')).missing.length, 100);
  for (const hostile of ['missing=-1', 'missing=abc', 'expiring=1.5']) await assert.rejects(ask(hostile), { status: 400 }, hostile);
});

test('an agent cannot open the list at any size', async () => {
  await assert.rejects(ask('missing=200', person('amy', 'agent')), { status: 403 });
});
