import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { addDemoData, demoDataStatus, removeDemoData, DEMO_DATASET } from '../src/demo-data.mjs';
import { openStore } from '../src/store.mjs';
import { reconcileRouting } from '../src/lead-routing.mjs';

const sets = ['listings', 'contacts', 'leads', 'conversations', 'tasks', 'calendar', 'deals'];
const now = new Date('2026-12-22T12:00:00+02:00');
const id = (kind, number) => DEMO_DATASET + '-' + kind + '-' + String(number).padStart(2, '0');
const has = (state, key, value) => state[key].some(row => row.id === value);

// Runs a change on a workspace holding the examples and returns what is left after removing them.
async function removedAfter(change = () => {}) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-examples-'));
  try {
    const store = await openStore(directory, { demo: false });
    await store.update(state => { addDemoData(state, { now }); });
    await store.update(change);
    let outcome;
    await store.update(state => { outcome = removeDemoData(state, { now }); });
    const state = store.snapshot();
    // Nothing that stays may point at something that has gone.
    const ids = new Set([...sets, 'pipelines', 'leadSources'].flatMap(key => state[key].map(row => row.id)));
    for (const found of JSON.stringify(sets.map(key => state[key])).match(/sylon-demo-v1-(listing|contact|lead|conversation|task|appointment|deal|source|pipeline)-\d+/g) ?? []) {
      assert.ok(ids.has(found), found + ' is still referred to');
    }
    return { state, outcome };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('untouched examples all go, and the workspace’s own pipelines and sources stay', async () => {
  const { state, outcome } = await removedAfter();
  assert.deepEqual(outcome, { removed: 130, kept: 0 });
  for (const key of sets) assert.equal(state[key].length, 0, key);
  assert.deepEqual(state.pipelines.map(row => row.id), ['sales', 'rentals']);
  assert.ok(state.leadSources.every(row => !row.id.startsWith(DEMO_DATASET)));
  assert.equal(demoDataStatus(state).loaded, false, 'the examples can be added again');
});

test('an enquiry passing its reply time by itself does not count as a change', async () => {
  const { outcome } = await removedAfter(state => { reconcileRouting(state, { members: [{ id: 'local' }], teams: [] }, new Date('2027-02-01T00:00:00Z')); });
  assert.equal(outcome.kept, 0);
});

test('what the person recorded on an untouched example stays, and so does the example', async () => {
  const { state } = await removedAfter(state => {
    state.ficaFiles.push({ id: id('contact', 3), type: 'person', items: [], history: [] });
    state.marketingPermissions.push({ id: id('contact', 4), status: 'declined', at: now.toISOString(), history: [] });
    state.mandates.push({ id: id('listing', 6), type: 'Sole', sellerId: '' });
  });
  assert.ok(has(state, 'contacts', id('contact', 3)) && has(state, 'contacts', id('contact', 4)) && has(state, 'listings', id('listing', 6)));
  assert.ok(!has(state, 'contacts', id('contact', 9)));
});

test('records the person made are never removed, nor the examples they use', async () => {
  const { state, outcome } = await removedAfter(state => {
    state.listings.push({ id: 'mine-listing', title: 'My own house' });
    state.tasks.push({ id: 'mine-task', title: 'Phone them back', contactId: id('contact', 2), ownerId: 'local', history: [] });
    state.calendar.push({ id: 'mine-viewing', title: 'My viewing', listingId: id('listing', 5), date: '2027-01-05' });
  });
  assert.ok(has(state, 'listings', 'mine-listing') && has(state, 'tasks', 'mine-task') && has(state, 'calendar', 'mine-viewing'));
  assert.ok(has(state, 'contacts', id('contact', 2)) && has(state, 'listings', id('listing', 5)));
  assert.ok(!has(state, 'contacts', id('contact', 9)), 'unrelated examples go');
  assert.ok(outcome.removed > 90 && outcome.kept > 0);
  assert.equal(demoDataStatus(state).removed, true);
});

test('an example the person changed stays, with what is linked to it', async () => {
  const { state } = await removedAfter(state => {
    state.deals[0].notes = 'They rang about the price.';
    state.listings[8].photo = { url: '/photos/fictional', contentType: 'image/png' };
  });
  const deal = state.deals.find(row => row.id === id('deal', 1));
  assert.ok(deal);
  assert.ok(has(state, 'contacts', deal.contactId) && has(state, 'listings', deal.listingId) && has(state, 'leads', deal.leadId));
  assert.ok(state.tasks.some(row => row.dealId === deal.id), 'what points at the changed deal stays');
  assert.ok(has(state, 'listings', id('listing', 9)));
});

test('something a feature saved against an example keeps it', async () => {
  const { state } = await removedAfter(state => {
    state.featureSettings.note = { about: id('contact', 14) };
    state.attachments.push({ id: 'file-1', recordId: id('listing', 12), name: 'Fictional mandate.pdf' });
  });
  assert.ok(has(state, 'contacts', id('contact', 14)) && has(state, 'listings', id('listing', 12)));
});

test('the desktop app adds and removes examples, and they tick nothing off', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-examples-http-'));
  const key = 'a'.repeat(64);
  const child = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_MODE: 'desktop', SYLON_DESKTOP_KEY: key, SYLON_DATA_DIR: directory, OPENAI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line');
    const api = async (path, data, code = 200) => {
      const response = await fetch(line.split(' · ')[1] + '/api/' + path, { method: data ? 'POST' : 'GET',
        headers: { 'x-sylon-desktop-key': key, 'Content-Type': 'application/json' }, body: data && JSON.stringify(data) });
      assert.equal(code === 200 && response.ok ? 200 : response.status, code, path);
      return response.json();
    };
    await api('demo-data', { action: 'destroy' }, 400);
    await api('demo-data', { action: 'add' });
    let workspace = await api('workspace');
    assert.equal(workspace.examples, true);
    assert.deepEqual(workspace.started, { listing: false, contact: false, enquiry: false, team: false });
    await api('leads', { name: 'Fictional Real Buyer', phone: '082 555 0122', consent: true, externalId: 'real-1' });
    // Longer than the server's own five second round of checks.
    await new Promise(resolve => setTimeout(resolve, 6000));
    const result = await api('demo-data', { action: 'remove' });
    assert.deepEqual([result.removed, result.kept, result.loaded], [130, 0, false]);
    workspace = await api('workspace');
    assert.equal(workspace.examples, false);
    assert.deepEqual(workspace.started, { listing: false, contact: true, enquiry: true, team: false });
    assert.equal((await api('demo-data', { action: 'remove' })).removed, 0);
  } finally {
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
    await rm(directory, { recursive: true, force: true });
  }
});

test('an agency has no example records: nobody can add or remove them there', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-examples-agency-'));
  const child = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_MODE: 'pilot', SYLON_DATA_DIR: directory,
    SYLON_PILOT_ADMIN_TOKEN: 'fictional-operator-code-long-enough-000', SYLON_PILOT_WHATSAPP_FILE: '', OPENAI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line');
    for (const action of ['add', 'remove']) {
      const response = await fetch(line.split(' · ')[1] + '/api/demo-data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });
      assert.ok([401, 403, 404].includes(response.status), String(response.status));
    }
  } finally {
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
    await rm(directory, { recursive: true, force: true });
  }
});
