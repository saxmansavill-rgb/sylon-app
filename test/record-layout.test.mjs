import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deepFreeze, produce } from '../src/draft.mjs';
import { initialPositions, joinState, planChanges, splitState, trackSaved } from '../src/record-layout.mjs';

const track = state => {
  const frozen = deepFreeze(state);
  const { rows } = splitState(frozen);
  return trackSaved(frozen, new Map([...rows].map(([key, items]) => [key, initialPositions(items)])));
};
const order = (saved, collection) => [...saved.positions.get(collection)].sort((a, b) => a[1] - b[1]).map(([id]) => id);

test('arrays of records with unique ids become rows; everything else stays in the settings value', () => {
  const state = { leads: [{ id: 'a' }, { id: 'b' }], rules: { round: true }, receipts: ['x'], notes: [{ text: 'no id' }], twins: [{ id: 'same' }, { id: 'same' }], empty: [], unset: undefined };
  const { meta, rows } = splitState(state);
  assert.deepEqual(meta.collections, ['leads', 'empty']);
  assert.deepEqual(Object.keys(meta.inline), ['rules', 'receipts', 'notes', 'twins']);
  const { unset, ...saved } = state;
  assert.equal(unset, undefined);
  assert.deepEqual(joinState(JSON.parse(JSON.stringify(meta)), rows), saved, 'undefined keys are left out, as in JSON');
});

test('a change writes only the records it touched and keeps their order', async () => {
  let state = { leads: [{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'c', n: 3 }], rules: {} };
  const saved = track(state);
  const step = async change => { state = (await produce(state, change)).state; const plan = planChanges(saved, state); plan.commit(); return plan; };
  let plan = await step(next => { next.leads.unshift({ id: 'z', n: 0 }); });
  assert.deepEqual(plan.upserts.map(row => row.id), ['z']);
  assert.equal(plan.metaChanged, false);
  plan = await step(next => { next.leads.unshift(next.leads.pop()); });
  assert.deepEqual(plan.upserts.map(row => row.id), ['c']);
  plan = await step(next => { next.leads.find(row => row.id === 'b').n = 9; next.leads = next.leads.filter(row => row.id !== 'a'); });
  assert.deepEqual(plan.upserts.map(row => row.id), ['b']);
  assert.deepEqual(plan.deletes, [{ collection: 'leads', id: 'a' }]);
  assert.deepEqual(order(saved, 'leads'), state.leads.map(row => row.id));
  assert.equal(planChanges(saved, (await produce(state, next => { next.leads.map(row => row.n); })).state).changed, false);
  plan = await step(next => { next.rules.round = true; });
  assert.equal(plan.metaChanged, true);
  assert.equal(plan.upserts.length, 0);
});

test('a collection that stops qualifying moves into the settings value and its rows are dropped', async () => {
  const state = deepFreeze({ leads: [{ id: 'a' }] });
  const saved = track(state);
  const next = (await produce(state, draft => { draft.leads.push({ name: 'no id' }); })).state;
  const plan = planChanges(saved, next);
  assert.deepEqual(plan.dropped, ['leads']);
  assert.deepEqual(JSON.parse(plan.metaText).inline.leads, [{ id: 'a' }, { name: 'no id' }]);
});

test('repeated inserts between the same neighbours stay ordered', async () => {
  let state = { rows: [{ id: 'first' }, { id: 'last' }] };
  const saved = track(state);
  for (let index = 0; index < 200; index++) {
    state = (await produce(state, draft => { draft.rows.splice(1, 0, { id: 'n' + index }); })).state;
    planChanges(saved, state).commit();
  }
  assert.deepEqual(order(saved, 'rows'), state.rows.map(row => row.id));
});

test('settings reloaded with reordered keys, as Postgres jsonb returns them, are not rewritten', async () => {
  const state = { rules: { zeta: 1, a: 2 }, leads: [{ id: 'a' }], note: 'x' };
  const { meta, rows } = splitState(state);
  const reordered = { keys: meta.keys, inline: { note: 'x', rules: { a: 2, zeta: 1 } }, format: 1, collections: meta.collections };
  const loaded = deepFreeze(joinState(reordered, rows));
  const saved = trackSaved(loaded, new Map([['leads', initialPositions(rows.get('leads'))]]));
  assert.equal(planChanges(saved, (await produce(loaded, () => {})).state).changed, false);
  assert.equal(planChanges(saved, (await produce(loaded, draft => { draft.unset = undefined; })).state).changed, false);
});

test('copy-on-write: unchanged records stay shared, results are frozen and saved drafts cannot be edited', async () => {
  const base = deepFreeze({ leads: [{ id: 'a', tags: ['x'] }, { id: 'b' }], rules: { on: true }, other: [{ id: 'o' }] });
  let kept;
  const { state, result } = await produce(base, draft => {
    kept = draft.leads[0];
    kept.tags.push('y');
    draft.leads.sort((x, y) => y.id.localeCompare(x.id));
    draft.copy = { ...draft.leads[1], note: draft.rules };
    return 'done';
  });
  assert.equal(result, 'done');
  assert.deepEqual(JSON.parse(JSON.stringify(state)), { leads: [{ id: 'b' }, { id: 'a', tags: ['x', 'y'] }], rules: { on: true }, other: [{ id: 'o' }], copy: { id: 'a', tags: ['x', 'y'], note: { on: true } } });
  assert.equal(state.other, base.other);
  assert.equal(state.leads[0], base.leads[1]);
  assert.equal(state.copy.note, base.rules);
  assert.ok(Object.isFrozen(state.leads[1].tags) && Object.isFrozen(state.copy));
  assert.deepEqual(base.leads[0].tags, ['x'], 'the previous state is untouched');
  assert.equal(kept.id, 'a');
  assert.throws(() => { kept.id = 'changed'; }, /saved already/);
  assert.equal((await produce(state, draft => { draft.leads.filter(row => row.tags).length; })).state, state, 'reading changes nothing');
});
