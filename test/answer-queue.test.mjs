import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leadQueue } from '../src/leads.mjs';
import { actorFor } from '../src/permissions.mjs';

// Fictional agency: one branch with a team (lee leads amy and kai), and ned outside it.
const members = [['pat', 'principal'], ['bea', 'branch-manager'], ['lee', 'team-leader'], ['amy', 'agent'], ['kai', 'agent'], ['ned', 'agent'], ['rory', 'read-only']]
  .map(([id, role]) => ({ id, name: id, role, branchId: id === 'ned' ? 'south' : 'north' }));
const teams = [{ id: 'alpha', branchId: 'north', memberIds: ['lee', 'amy', 'kai'] }];
const as = id => actorFor({ id, role: members.find(row => row.id === id).role, agency: true, members, teams });
let minute = 0;
const lead = (id, extra = {}) => ({ id, name: id, kind: 'enquiry', status: 'open', ownerId: '', createdBy: '', pool: null,
  receivedAt: '2026-12-22T08:00:00.000Z', responseDueAt: '2026-12-22T09:' + String(++minute).padStart(2, '0') + ':00.000Z', ...extra });
const workspace = { leads: [
  lead('amys', { ownerId: 'amy' }), lead('neds', { ownerId: 'ned', escalatedAt: '2026-12-22T09:00:00.000Z' }), lead('open'),
  lead('pooled', { pool: { teamId: 'alpha', claimUntil: '2026-12-22T10:00:00.000Z' } }),
  lead('worked', { ownerId: 'amy', status: 'worked' }), lead('gone', { ownerId: 'amy', deletedAt: '2026-12-22T09:00:00.000Z' }),
  lead('saved', { ownerId: 'amy', kind: 'property_saved' })
] };
const answer = id => leadQueue(workspace, as(id), '', new URLSearchParams()).answer;
const ids = id => answer(id).leads.map(row => row.id);

test('enquiries to answer are your own, ones you can give out and ones you can claim, never more than you may see', () => {
  assert.deepEqual(ids('amy'), ['amys', 'pooled']);
  assert.deepEqual(ids('kai'), ['pooled']);
  assert.deepEqual(ids('ned'), ['neds']);
  assert.deepEqual(ids('pat'), ['open', 'pooled']);
  assert.deepEqual(ids('lee'), ['pooled']);
  assert.deepEqual(ids('rory'), []);
  for (const { id } of members) {
    const visible = leadQueue(workspace, as(id), '', new URLSearchParams()).leads.map(row => row.id);
    for (const row of ids(id)) assert.ok(visible.includes(row), id + ' must not be shown ' + row);
  }
});

test('a manager still learns of overdue enquiries held by someone else', () => {
  assert.equal(answer('pat').teamOverdue, 1);
  assert.equal(answer('amy').teamOverdue, 0);
});

test('someone working alone is shown every open enquiry, oldest deadline first, five at a time', () => {
  const alone = { leads: Array.from({ length: 7 }, (_, index) => lead('lead-' + index, { ownerId: '' })).reverse() };
  const result = leadQueue(alone, actorFor({ id: '' }), '', new URLSearchParams()).answer;
  assert.equal(result.total, 7);
  assert.deepEqual(result.leads.map(row => row.id), ['lead-0', 'lead-1', 'lead-2', 'lead-3', 'lead-4']);
  assert.equal(result.teamOverdue, 0);
});
