import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { alertView, applyAlertAction } from '../src/alerts.mjs';
import { openStore } from '../src/store.mjs';
import { reviewWorkflowDraft, workflowRuns } from '../src/workflows.mjs';
import { actorFor } from '../src/permissions.mjs';
import { revision } from '../src/work.mjs';

const now = new Date('2026-11-27T12:00:00+02:00');
const actor = { id: 'local', manage: true, agency: false, members: [], teams: [] };
const task = (id, extra = {}) => ({ id, title: 'Call ' + id, kind: 'Call', priority: 'Normal', due: '2026-11-27', ownerId: 'local', completedAt: '', history: [], ...extra });
const request = suffix => 'alert-request-test-' + suffix;
async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-alerts-'));
  try {
    const store = await openStore(directory, { demo: false });
    await run(store, directory);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('clear all covers queues above the display cap without changing source work, and undo replays safely', async () => fixture(async store => {
  await store.update(state => { for (let i = 0; i < 460; i++) state.tasks.push(task('task-' + i)); });
  const state = structuredClone(store.snapshot()); // a scratch copy: saved records are shared and frozen
  const before = structuredClone(state.tasks);
  assert.equal(alertView(state, actor, now).rows.length, 80);
  assert.equal(alertView(state, actor, now).total, 460);
  const data = { action: 'clear', requestId: request('clear'), issuedAt: now.toISOString() };
  const cleared = applyAlertAction(state, actor, data, now);
  assert.equal(cleared.changed, 460);
  assert.equal(cleared.total, 0);
  assert.deepEqual(state.tasks, before);
  assert.equal(state.workflowAlerts.local.length, 460);
  const replay = applyAlertAction(state, actor, data, now);
  assert.equal(replay.undoToken, cleared.undoToken);
  assert.equal(replay.total, 0);
  state.tasks[0].completedAt = now.toISOString();
  state.tasks[1].title = 'Changed after dismissal';
  const undone = applyAlertAction(state, actor, { action: 'undo', token: cleared.undoToken, requestId: request('undo') }, now);
  assert.equal(undone.changed, 458);
  assert.equal(undone.total, 459);
  assert.throws(() => applyAlertAction(state, actor, { action: 'undo', token: cleared.undoToken }, now), error => error.status === 409);
}));

test('dismissals stay per agent, unavailable sources stay private, and changed source revisions return', async () => fixture(async store => {
  const roster = { manage: false, agency: true, members: [{ id: 'a' }, { id: 'b' }], teams: [] };
  const a = { ...roster, id: 'a' }, b = { ...roster, id: 'b' };
  await store.update(state => {
    state.tasks.push(task('a-task', { ownerId: 'a' }), task('b-task', { ownerId: 'b' }));
    state.leads.push({ id: 'deleted', name: 'Private deleted lead', kind: 'enquiry', status: 'open', ownerId: 'a', deletedAt: now.toISOString() },
      { id: 'activity', name: 'Property view', kind: 'property_viewed', status: 'open', ownerId: 'a' });
    state.whatsappThreads.push({ id: 'excluded', contact: 'Private chat', excluded: true, handoff: { status: 'waiting' }, messages: [] });
  });
  const state = structuredClone(store.snapshot()); // a scratch copy: saved records are shared and frozen
  assert.deepEqual(alertView(state, a, now).rows.map(row => row.recordId), ['a-task']);
  const hiddenB = alertView(state, b, now).rows[0].id;
  assert.equal(applyAlertAction(state, a, { id: hiddenB }, now).changed, 0);
  const original = alertView(state, a, now).rows[0];
  const cleared = applyAlertAction(state, a, { id: original.id }, now);
  assert.equal(alertView(state, a, now).total, 0);
  assert.equal(alertView(state, b, now).total, 1);
  assert.throws(() => applyAlertAction(state, b, { action: 'undo', token: cleared.undoToken }, now), error => error.status === 409);
  state.tasks[0].title = 'A new next step';
  assert.equal(alertView(state, a, now).total, 1);
  assert.notEqual(alertView(state, a, now).rows[0].id, original.id);
  const newAlert = alertView(state, a, now).rows[0];
  applyAlertAction(state, a, { id: newAlert.id }, now);
  assert.deepEqual(state.workflowAlerts.a, [newAlert.id]);
}));

test('reading a handoff does not revive it, but a new incoming request does', async () => fixture(async store => {
  await store.update(state => state.whatsappThreads.push({ id: 'thread', contact: 'Amara',
    inbox: { readBy: {}, ownerId: '' }, handoff: { status: 'waiting', messageId: 'first', urgent: true },
    messages: [{ id: 'first', direction: 'incoming', type: 'text', text: 'Please review the offer.' }] }));
  const state = structuredClone(store.snapshot()); // a scratch copy: saved records are shared and frozen
  const item = alertView(state, actor, now).rows[0];
  applyAlertAction(state, actor, { id: item.id }, now);
  state.whatsappThreads[0].inbox.readBy.local = now.toISOString();
  assert.equal(alertView(state, actor, now).total, 0);
  state.whatsappThreads[0].messages.push({ id: 'second', direction: 'incoming', type: 'text', text: 'New condition to review.' });
  assert.equal(alertView(state, actor, now).total, 1);
}));

test('Remind tomorrow persists a guarded due-date change and undo preserves other task fields and links', async () => fixture(async store => {
  await store.update(state => state.tasks.push(task('call', { listingId: 'missing-legacy-listing', leadId: 'old-lead', threadId: 'old-thread', notes: 'Keep these notes' }),
    task('review', { kind: 'Document review', dealId: 'deal' })));
  const state = structuredClone(store.snapshot()); // a scratch copy: saved records are shared and frozen
  const original = structuredClone(state.tasks[0]);
  const reminder = alertView(state, actor, now).rows.find(row => row.recordId === 'call');
  const review = alertView(state, actor, now).rows.find(row => row.recordId === 'review');
  assert.equal(review.canSnooze, false);
  assert.throws(() => applyAlertAction(state, actor, { action: 'snooze', id: review.id, version: review.version }, now), error => error.status === 404);
  const input = { action: 'snooze', id: reminder.id, version: reminder.version, requestId: request('snooze') };
  const moved = applyAlertAction(state, actor, input, now);
  assert.equal(state.tasks[0].due, '2026-11-28');
  assert.equal(state.tasks[0].completedAt, '');
  assert.equal(alertView(state, actor, now).rows.some(row => row.recordId === 'call'), false);
  const replay = applyAlertAction(state, actor, input, now);
  assert.equal(replay.undoToken, moved.undoToken);
  assert.equal(state.tasks[0].history.length, 1);
  applyAlertAction(state, actor, { action: 'undo', token: moved.undoToken }, now);
  assert.equal(state.tasks[0].due, original.due);
  const fields = row => Object.fromEntries(Object.entries(row).filter(([key]) => !['due', 'history'].includes(key)));
  assert.deepEqual(fields(state.tasks[0]), fields(original));
  assert.equal(alertView(state, actor, now).rows.some(row => row.recordId === 'call'), true);
  assert.equal(alertView(state, actor, new Date('2026-11-28T12:00:00+02:00')).rows.some(row => row.recordId === 'call'), true);
}));

test('snooze and undo reject stale versions and changed ownership', async () => fixture(async store => {
  await store.update(state => state.tasks.push(task('call')));
  const state = structuredClone(store.snapshot()); // a scratch copy: saved records are shared and frozen
  let reminder = alertView(state, actor, now).rows[0];
  state.tasks[0].title = 'Another edit';
  assert.throws(() => applyAlertAction(state, actor, { action: 'snooze', id: reminder.id, version: reminder.version }, now), error => error.status === 412);
  reminder = alertView(state, actor, now).rows[0];
  const moved = applyAlertAction(state, actor, { action: 'snooze', id: reminder.id, version: reminder.version }, now);
  state.tasks[0].notes = 'A new note';
  assert.throws(() => applyAlertAction(state, actor, { action: 'undo', token: moved.undoToken }, now), error => error.status === 409);
  state.tasks[0].due = '2026-11-27';
  reminder = alertView(state, actor, now).rows[0];
  const movedAgain = applyAlertAction(state, actor, { action: 'snooze', id: reminder.id, version: reminder.version }, now);
  state.tasks[0].ownerId = 'other';
  assert.throws(() => applyAlertAction(state, actor, { action: 'undo', token: movedAgain.undoToken }, now), error => error.status === 404);
}));

test('legacy dismissals migrate, and request reuse or expired retries cannot clear fresh work', async () => fixture(async store => {
  await store.update(state => state.tasks.push(task('legacy')));
  const state = structuredClone(store.snapshot()); // a scratch copy: saved records are shared and frozen
  state.workflowAlerts.local = ['task:legacy:2026-11-27'];
  assert.equal(alertView(state, actor, now).total, 0);
  applyAlertAction(state, actor, { action: 'clear' }, now);
  assert.match(state.workflowAlerts.local[0], /^task:legacy:[a-f\d]{24}$/);
  state.tasks[0].title = 'A meaningful update';
  assert.equal(alertView(state, actor, now).total, 1);
  const input = { action: 'clear', requestId: request('ambiguous'), issuedAt: now.toISOString() };
  const result = applyAlertAction(state, actor, input, now);
  state.tasks.push(task('new-arrival'));
  const replay = applyAlertAction(state, actor, input, now);
  assert.equal(replay.undoToken, result.undoToken);
  assert.equal(replay.total, 1);
  assert.throws(() => applyAlertAction(state, actor, { ...input, action: 'dismiss', id: 'new-arrival' }, now), error => error.status === 409);
  const later = new Date(now.valueOf() + 6 * 60_000);
  assert.throws(() => applyAlertAction(state, actor, input, later), error => error.status === 409);
  assert.equal(alertView(state, actor, later).total, 1);
}));

test('older unresolved workflow alerts remain visible and their run can be opened beyond the latest100', async () => fixture(async store => {
  await store.update(state => {
    state.contacts.push({ id: 'contact', name: 'Amara', archivedAt: '' });
    for (let i = 0; i < 130; i++) state.workflowRuns.push({ id: 'run-' + i, contactId: 'contact', ownerId: 'local', name: 'Run ' + i, status: i === 0 ? 'failed' : 'completed', history: [] });
  });
  const state = structuredClone(store.snapshot()); // a scratch copy: saved records are shared and frozen
  assert.equal(workflowRuns(state, actor, new URLSearchParams()).length, 100);
  assert.equal(alertView(state, actor, now).rows[0].recordId, 'run-0');
  assert.equal(workflowRuns(state, actor, new URLSearchParams({ id: 'run-0' }))[0].id, 'run-0');
}));

test('dismissed state and undo receipts survive workspace reopen', async () => fixture(async (store, directory) => {
  await store.update(state => state.tasks.push(task('persist')));
  let result;
  await store.update(state => { result = applyAlertAction(state, actor, { action: 'clear' }, now); });
  const reopened = await openStore(directory, { demo: false });
  assert.equal(alertView(reopened.snapshot(), actor, now).total, 0);
  await reopened.update(state => { applyAlertAction(state, actor, { action: 'undo', token: result.undoToken }, now); });
  assert.equal(alertView(reopened.snapshot(), actor, now).total, 1);
}));

test('read-only members cannot snooze a task or review a draft', async () => fixture(async store => {
  await store.update(state => { state.tasks.push(task('task-1', { ownerId: 'rory' })); });
  const state = structuredClone(store.snapshot());
  const rory = role => actorFor({ id: 'rory', role, agency: true, members: [{ id: 'rory', role, branchId: 'north' }], branches: [{ id: 'north' }] });
  const [row] = alertView(state, rory('agent'), now).rows;
  assert.equal(row.canSnooze, true);
  const [seen] = alertView(state, rory('read-only'), now).rows;
  assert.equal(seen.canSnooze, false);
  assert.throws(() => applyAlertAction(state, rory('read-only'), { action: 'snooze', id: row.id, version: row.version }, now), error => error.status === 404);
  assert.equal(state.tasks.find(item => item.id === 'task-1').due, '2026-11-27');
  // Someone made read-only after snoozing cannot undo it either.
  const snoozed = applyAlertAction(state, rory('agent'), { action: 'snooze', id: row.id, version: row.version }, now);
  assert.throws(() => applyAlertAction(state, rory('read-only'), { action: 'undo', token: snoozed.undoToken }, now), error => error.status === 404);
  assert.throws(() => reviewWorkflowDraft(state, { action: 'dismiss-draft', id: 'run', draftId: 'draft' }, rory('read-only'), now), error => error.status === 403);
}));
