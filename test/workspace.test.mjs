import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createWhatsApp } from '../src/whatsapp.mjs';
import { createBrain } from '../src/brain.mjs';
import { applyInboxAction, authorizeWhatsApp, inboxDetail } from '../src/inbox.mjs';
import { localDay } from '../src/overview.mjs';
import { openStore } from '../src/store.mjs';
import { closeSqlite, registerSqlite } from '../src/sqlite-storage.mjs';
import { blockWrites, readStored, writeStored } from './stored-state.mjs';
import { report } from '../src/work-insights.mjs';
import { once } from 'node:events';
import { cp, mkdtemp, rm, readFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

async function launch(directory, env = {}) {
  const server = spawn(process.execPath, ['src/server.mjs'], {
    env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory, ...env },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const output = createInterface({ input: server.stdout });
  const address = await Promise.race([
    once(output, 'line').then(([line]) => line.split(' · ')[1]),
    once(server, 'exit').then(([code]) => { throw new Error('Server exited before startup: ' + code); })
  ]);
  return {
    address,
    request: (path, method = 'GET', body, headers = {}) => fetch(address + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: JSON.stringify(body)
    }),
    async stop() {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
  };
}

test('desktop workspaces start empty, require the app key and persist across launches', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-desktop-'));
  const key = createHash('sha256').update(randomUUID()).digest('hex');
  const headers = { 'X-Sylon-Desktop-Key': key };
  const environment = { SYLON_MODE: 'desktop', SYLON_DESKTOP_KEY: key, SYLON_PUBLIC_ORIGIN: '' };
  let server;
  try {
    server = await launch(directory, environment);
    assert.equal((await server.request('/')).status, 403);
    assert.equal((await server.request('/api/workspace', 'GET', undefined, { 'X-Sylon-Desktop-Key': 'a'.repeat(64) })).status, 403);
    assert.equal((await server.request('/api/session', 'GET', undefined, headers).then(response => response.json())).mode, 'desktop');
    const workspace = await server.request('/api/workspace', 'GET', undefined, headers).then(response => response.json());
    assert.deepEqual(workspace.listings, []);
    assert.deepEqual(workspace.conversations, []);
    assert.equal(workspace.brainStatus.local, true);
    assert.equal(workspace.brainStatus.enabled, false);
    assert.equal((await server.request('/api/assistant/connection')).status, 403);
    assert.equal((await server.request('/api/assistant/connection', 'POST', {
      action: 'connect', baseUrl: 'https://example.com', model: 'test-model'
    }, headers)).status, 400);

    const listing = { title: 'Desktop fixture', area: 'Cape Town', status: 'Active', price: 1250000 };
    assert.equal((await server.request('/api/listings', 'POST', listing, headers)).status, 201);
    await server.stop();
    server = undefined;
    server = await launch(directory, environment);
    const saved = await server.request('/api/workspace', 'GET', undefined, headers).then(response => response.json());
    assert.equal(saved.listings[0].title, listing.title);
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('records validate and survive restart, and Sylon uses saved context', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-v1-'));
  let server;
  try {
    server = await launch(directory);
    const home = await server.request('/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Sylon assistant/);
    assert.equal((await server.request('/assets/sylon-white.png')).status, 200);
    const tour = await server.request('/tour.js');
    assert.equal(tour.status, 200);
    assert.match(tour.headers.get('content-type'), /text\/javascript/);
    for (const path of ['/theme-init.js', '/desktop-launch.js']) {
      const asset = await server.request(path);
      assert.equal(asset.status, 200);
      assert.match(asset.headers.get('content-type'), /text\/javascript/);
    }

    const listing = { title: '7 Sample Close', area: 'Cape Town', status: 'Active', price: 2250000 };
    const [created, second] = await Promise.all([
      server.request('/api/listings', 'POST', listing),
      server.request('/api/listings', 'POST', { ...listing, title: '8 Sample Close' })
    ]);
    assert.equal(created.status, 201);
    assert.equal(second.status, 201);
    const workspace = await (await server.request('/api/workspace')).json();
    const property = workspace.listings.find(row => row.title === listing.title);
    assert.ok(property);
    assert.ok(workspace.listings.some(row => row.title === '8 Sample Close'));

    const conversation = {
      contact: 'Demo Tester', channel: 'Phone', listingId: property.id,
      notes: 'Requested a floor plan.', nextAction: 'Send the floor plan', followUp: '2026-11-11'
    };
    const invalidDate = await server.request('/api/conversations', 'POST', { ...conversation, followUp: '2026-02-30' });
    assert.equal(invalidDate.status, 400);
    const foreignOrigin = await server.request('/api/conversations', 'POST', conversation, { Origin: 'https://example.org' });
    assert.equal(foreignOrigin.status, 403);
    const logged = await server.request('/api/conversations', 'POST', conversation);
    assert.equal(logged.status, 201);
    const saved = (await logged.json()).record;

    const updated = await server.request('/api/conversations/' + saved.id, 'PUT', { ...conversation, nextAction: 'Confirm Thursday viewing' });
    assert.equal(updated.status, 200);
    const sold = await server.request('/api/listings/' + property.id, 'PUT', { ...listing, status: 'Sold' });
    assert.equal(sold.status, 200);
    await server.stop();
    server = undefined;
    server = await launch(directory);

    const restored = await (await server.request('/api/workspace')).json();
    assert.equal(restored.listings.find(row => row.id === property.id).status, 'Sold');
    assert.equal(restored.conversations.find(row => row.id === saved.id).listingId, property.id);
    const response = await server.request('/api/assistant', 'POST', { question: 'Draft a reply for Demo Tester' });
    assert.equal(response.status, 200);
    const { mode, answer } = await response.json();
    assert.equal(mode, 'demo');
    assert.match(answer, /7 Sample Close/);
    assert.match(answer, /Confirm Thursday viewing/);
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('desktop demo data is opt-in, additive and idempotent behind the app boundary', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-demo-api-'));
  const key = createHash('sha256').update(randomUUID()).digest('hex');
  const headers = { 'X-Sylon-Desktop-Key': key };
  let server;
  try {
    server = await launch(directory, { SYLON_MODE: 'desktop', SYLON_DESKTOP_KEY: key, SYLON_PUBLIC_ORIGIN: '',
      SYLON_APP_VERSION: '2.0.1', SYLON_UPDATE_STATE: 'not-configured' });
    assert.equal((await server.request('/api/demo-data')).status, 403);
    assert.equal((await server.request('/api/desktop/status')).status, 403);
    assert.equal((await server.request('/api/demo-data', 'POST', { action: 'add' }, { ...headers, Origin: 'https://example.org' })).status, 403);
    const get = async path => (await server.request(path, 'GET', undefined, headers)).json();
    assert.equal((await get('/api/demo-data')).loaded, false);
    assert.equal((await get('/api/desktop/status')).version, '2.0.1');
    const personal = { title: 'Keep my own listing', area: 'Rivonia', price: 2200000, status: 'Draft' };
    const saved = await (await server.request('/api/listings', 'POST', personal, headers)).json();
    const own = saved.listings.find(row => row.title === personal.title);
    const responses = await Promise.all([1, 2].map(() => server.request('/api/demo-data', 'POST', { action: 'add' }, headers)));
    assert.deepEqual(responses.map(response => response.status), [200, 200]);
    const status = await get('/api/demo-data');
    assert.equal(status.loaded, true);
    const state = await get('/api/workspace');
    assert.equal(state.listings.length, status.counts.listings + 1);
    assert.deepEqual(state.listings.find(row => row.id === own.id), own);
    // Desktop mode keeps the workspace in the data folder's SQLite file when this runtime has node:sqlite.
    await registerSqlite(directory);
    const store = await openStore(directory, { demo: false });
    const populated = store.snapshot();
    for (const field of ['contacts', 'leads', 'tasks', 'calendar', 'deals', 'conversations']) assert.ok(populated[field].length >= 10, field);
    assert.equal(populated.whatsappThreads.length, 0);
    const demoListing = state.listings.find(row => row.demoDataset);
    const edited = await (await server.request('/api/listings/' + demoListing.id, 'PUT', {
      ...demoListing, title: 'Edited fictional property', demo: false, demoDataset: 'untrusted'
    }, headers)).json();
    assert.equal(edited.listings.find(row => row.id === demoListing.id).demoDataset, demoListing.demoDataset);
    assert.equal(edited.listings.find(row => row.id === demoListing.id).demo, true);
    await server.stop();
    server = await launch(directory);
    assert.equal((await server.request('/api/demo-data', 'POST', { action: 'add' })).status, 404);
    assert.equal((await server.request('/api/desktop/status')).status, 404);
  } finally {
    if (server) await server.stop();
    closeSqlite();
    await rm(directory, { recursive: true, force: true });
  }
});

const coreListing = { title: 'Photo test property', area: 'Cape Town', status: 'Active', price: 2000000 };

test('rich listings and photos survive restart; old forms and failed replacements preserve data', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-photos-'));
  let server;
  try {
    server = await launch(directory);
    const legacy = await (await server.request('/api/workspace')).json();
    assert.equal(legacy.listings[0].description, null);
    assert.equal(legacy.listings[0].photo, null);
    const bytes = await readFile('public/assets/sylon-white.png');
    const photo = { contentType: 'image/png', dataBase64: bytes.toString('base64') };
    const details = { description: 'Sunny home', bedrooms: 3, bathrooms: 2.5, sizeM2: 125.75, property24Url: 'https://www.property24.com/for-sale/example/123' };
    const created = await server.request('/api/listings', 'POST', { ...coreListing, ...details, photo });
    assert.equal(created.status, 201);
    let record = (await created.json()).listings[0];
    const path = '/api/listings/' + record.id;
    const originalPhoto = record.photo;
    assert.deepEqual(Object.keys(originalPhoto).sort(), ['contentType', 'sizeBytes', 'url']);
    assert.equal(originalPhoto.sizeBytes, bytes.length);
    let served = await server.request(originalPhoto.url);
    assert.equal(served.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), bytes);
    const edit = await server.request(path, 'PUT', { ...coreListing, status: 'Sold' });
    assert.equal(edit.status, 200);
    record = (await edit.json()).listings.find(row => row.id === record.id);
    for (const [key, value] of Object.entries(details)) assert.equal(record[key], value);
    assert.deepEqual(record.photo, originalPhoto);
    await server.stop(); server = undefined;
    server = await launch(directory);
    const restored = (await (await server.request('/api/workspace')).json()).listings.find(row => row.id === record.id);
    assert.deepEqual(restored, record);
    assert.deepEqual(Buffer.from(await (await server.request(originalPhoto.url)).arrayBuffer()), bytes);

    for (const invalid of [
      { bedrooms: -1 }, { bedrooms: 1.5 }, { bathrooms: 2.2 }, { sizeM2: 0 }, { sizeM2: '100' },
      { description: 'x'.repeat(10001) }, { property24Url: 'https://property24.com.evil.test/a' },
      { property24Url: 'javascript:alert(1)' }, { property24Url: 'https://user:pass@property24.com/a' },
      { photo: { contentType: 'image/png', dataBase64: 'bad!' } }
    ]) assert.equal((await server.request(path, 'PUT', { ...coreListing, ...invalid })).status, 400);
    assert.equal((await server.request(path, 'PUT', { ...coreListing, photo: { ...photo, contentType: 'image/jpeg' } })).status, 415);
    assert.equal((await server.request(path, 'PUT', { ...coreListing, photo: { contentType: 'image/svg+xml', dataBase64: Buffer.from('<svg/>').toString('base64') } })).status, 415);
    assert.equal((await server.request(path, 'PUT', { ...coreListing, photo: { ...photo, dataBase64: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64') } })).status, 413);
    assert.equal((await server.request(path, 'PUT', { ...coreListing, description: 'x'.repeat(8 * 1024 * 1024) })).status, 413);
    assert.equal((await server.request(originalPhoto.url, 'GET', undefined, { Origin: 'https://example.org' })).status, 403);
    assert.equal((await server.request('/photos/unknown')).status, 404);

    // A failed atomic record write must not replace the in-memory state or photo.
    const blocked = await blockWrites(directory, 'workspace');
    assert.equal((await server.request(path, 'PUT', { ...coreListing, description: 'Must not persist', photo })).status, 500);
    await blocked.release();
    assert.deepEqual((await (await server.request('/api/workspace')).json()).listings.find(row => row.id === record.id), record);
    assert.deepEqual(await readdir(join(directory, 'photos')), [originalPhoto.url.split('/').at(-1)]);
    assert.equal((await server.request(originalPhoto.url)).status, 200);
    await server.stop(); server = undefined;
    server = await launch(directory);
    assert.deepEqual((await (await server.request('/api/workspace')).json()).listings.find(row => row.id === record.id), record);

    const replaced = await server.request(path, 'PUT', { ...coreListing, photo });
    assert.equal(replaced.status, 200);
    const replacement = (await replaced.json()).listings.find(row => row.id === record.id).photo;
    assert.notEqual(replacement.url, originalPhoto.url);
    assert.equal((await server.request(originalPhoto.url)).status, 404);
    assert.deepEqual(Buffer.from(await (await server.request(replacement.url)).arrayBuffer()), bytes);
    const cleared = await server.request(path, 'PUT', { ...coreListing, photo: null, description: null, bedrooms: null, bathrooms: null, sizeM2: null, property24Url: '' });
    assert.equal(cleared.status, 200);
    const clearRecord = (await cleared.json()).listings.find(row => row.id === record.id);
    for (const key of [...Object.keys(details), 'photo']) assert.equal(clearRecord[key], null);
    assert.equal((await server.request(replacement.url)).status, 404);
    assert.deepEqual(await readdir(join(directory, 'photos')), []);

    // An unwritable photo destination also leaves the existing record untouched.
    await rm(join(directory, 'photos'), { recursive: true });
    await writeFile(join(directory, 'photos'), 'blocked');
    assert.equal((await server.request(path, 'PUT', { ...coreListing, photo })).status, 500);
    assert.deepEqual((await (await server.request('/api/workspace')).json()).listings.find(row => row.id === record.id), clearRecord);
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('write keys survive retries and stale revisions cannot undo a later edit', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-write-keys-'));
  let server;
  try {
    server = await launch(directory);
    const data = { title: 'Retry sample listing', area: 'Cape Town', status: 'Active', price: 1850000 };
    const key = { 'Idempotency-Key': 'create-listing-test-1' };
    const requestCreate = () => server.request('/api/listings', 'POST', data, key);
    const responses = await Promise.all([requestCreate(), requestCreate()]);
    assert.deepEqual(responses.map(response => response.status), [201, 201]);
    const created = await responses[0].json();
    const listing = created.listings.find(row => row.title === data.title);
    assert.equal(created.savedVersion, listing.version);
    const replay = await responses[1].json();
    assert.equal(replay.listings.filter(row => row.title === data.title).length, 1);
    assert.equal(replay.savedVersion, listing.version);
    assert.equal((await server.request('/api/listings', 'POST', { ...data, price: 2 }, key)).status, 409);
    assert.equal(Object.hasOwn(replay, 'requests'), false);

    const path = '/api/listings/' + listing.id;
    const changed = { ...data, status: 'Sold' };
    const editHeaders = { 'If-Match': '"' + listing.version + '"', 'Idempotency-Key': 'change-listing-test-1' };
    const edit = await server.request(path, 'PUT', changed, editHeaders);
    assert.equal(edit.status, 200);
    const edited = await edit.json();
    const latest = { ...changed, price: 2000000 };
    const subsequent = await server.request(path, 'PUT', latest, { 'If-Match': '"' + edited.savedVersion + '"' });
    assert.equal(subsequent.status, 200);
    const staleUndo = await server.request(path, 'PUT', data, { 'If-Match': '"' + edited.savedVersion + '"' });
    assert.equal(staleUndo.status, 412);

    await server.stop();
    server = undefined;
    server = await launch(directory);
    const retried = await server.request(path, 'PUT', changed, editHeaders);
    assert.equal(retried.status, 200);
    const workspace = await retried.json();
    assert.equal(workspace.savedVersion, edited.savedVersion);
    assert.equal(workspace.listings.find(row => row.id === listing.id).price, latest.price);
    assert.equal((await requestCreate()).status, 201);
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});


const whatsappEnv = {
  WHATSAPP_APP_SECRET: 'test-app-secret',
  WHATSAPP_VERIFY_TOKEN: 'test-verification-token',
  WHATSAPP_PHONE_NUMBER_ID: '11111',
  WHATSAPP_ACCESS_TOKEN: 'test-only',
  WHATSAPP_GRAPH_VERSION: 'v99.0',
  WHATSAPP_AUTO_REPLY: '1'
};
const sender = '15550100001';
function incoming(id, text, from = sender, phoneId = whatsappEnv.WHATSAPP_PHONE_NUMBER_ID) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: phoneId }, contacts: [{ wa_id: from, profile: { name: 'Example Buyer' } }],
      messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }]
    } }] }]
  };
}
function signed(payload) {
  const raw = Buffer.from(JSON.stringify(payload));
  return [raw, 'sha256=' + createHmac('sha256', whatsappEnv.WHATSAPP_APP_SECRET).update(raw).digest('hex')];
}

test('signed WhatsApp events create one persistent handoff and preserve legacy tasks', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-webhooks-'));
  let server;
  try {
    const legacy = { listings: [], conversations: [], tasks: [{ id: 'legacy-task', title: 'Previously saved task' }] };
    await writeFile(join(directory, 'workspace.json'), JSON.stringify(legacy));
    server = await launch(directory, { ...whatsappEnv, WHATSAPP_AUTO_REPLY: '0', WHATSAPP_ACCESS_TOKEN: '' });
    const initial = await (await server.request('/api/workspace')).json();
    assert.deepEqual(initial.whatsappThreads, []);
    assert.equal(initial.tasks, undefined);
    assert.equal((await server.request('/api/tasks', 'POST', {})).status, 400);
    const tasks = await (await server.request('/api/tasks')).json();
    assert.equal(tasks.rows[0].title, 'Previously saved task');
    const verification = '/webhooks/whatsapp?hub.mode=subscribe&hub.challenge=12345&hub.verify_token=';
    assert.equal(await (await server.request(verification + whatsappEnv.WHATSAPP_VERIFY_TOKEN)).text(), '12345');
    assert.equal((await server.request(verification + 'wrong')).status, 403);
    const [raw, signature] = signed(incoming('lease-1', 'Can you send me the lease agreement?'));
    const post = sig => fetch(server.address + '/webhooks/whatsapp', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body: raw
    });
    assert.equal((await post('sha256=invalid')).status, 403);
    assert.equal((await post(signature)).status, 200);
    assert.equal((await post(signature)).status, 200);
    const [thread] = (await (await server.request('/api/workspace')).json()).whatsappThreads;
    assert.equal(thread.handoff.title, 'Review lease request');
    assert.equal(thread.handoff.status, 'waiting');
    assert.equal(thread.messages.length, 1);
    const endpoint = '/api/whatsapp/threads/' + thread.id;
    assert.equal((await server.request(endpoint, 'POST', { action: 'resolve' })).status, 409);
    assert.equal((await server.request(endpoint, 'POST', { action: 'take-over' })).status, 200);
    await server.stop(); server = undefined;
    server = await launch(directory, { ...whatsappEnv, WHATSAPP_AUTO_REPLY: '0', WHATSAPP_ACCESS_TOKEN: '' });
    const restored = (await (await server.request('/api/workspace')).json()).whatsappThreads[0];
    assert.equal(restored.handoff.status, 'owned');
    assert.equal(restored.messages[0].text, 'Can you send me the lease agreement?');
    assert.deepEqual((await readStored(directory, 'workspace')).tasks.map(({ id, title }) => ({ id, title })), legacy.tasks);
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('WhatsApp prepares drafts and sends only after an explicit agent reply', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-triage-'));
  try {
    const store = await openStore(directory);
    const sent = [];
    const integration = createWhatsApp({ store, env: { ...whatsappEnv, WHATSAPP_AUTO_REPLY: '0' }, fetchMessage: async (url, options) => {
      assert.equal(url, 'https://graph.facebook.com/v99.0/11111/messages');
      sent.push(JSON.parse(options.body));
      return Response.json({ messages: [{ id: 'out-' + sent.length }] });
    } });
    const receive = (id, text, from, phoneId) => integration.receive(...signed(incoming(id, text, from, phoneId)));
    const thread = () => store.snapshot().whatsappThreads.find(row => row.sender === sender);
    await receive('1', 'What is the asking price for 18 Kloof Street?', sender, '99999');
    assert.equal(sent.length, 0);
    assert.equal(thread(), undefined);
    await Promise.all([receive('1', 'What is the asking price for 18 Kloof Street?'), receive('1', 'What is the asking price for 18 Kloof Street?')]);
    assert.equal(sent.length, 0);
    assert.match(thread().draft.text, /18 Kloof Street/);
    assert.equal(thread().handoff, null);
    assert.equal(store.snapshot().activity.length, 1);
    assert.equal(store.snapshot().activity[0].source, 'whatsapp');
    await integration.action(thread().id, { action: 'take-over' });
    assert.equal(thread().handoff.manual, true);
    assert.match(thread().draft.text, /18 Kloof Street/);

    await receive('2', 'What is the price and can you send the lease agreement?');
    assert.equal(sent.length, 0);
    assert.equal(thread().draft, null);
    assert.equal(thread().handoff.manual, false);
    assert.equal(thread().handoff.title, 'Review lease request');
    await receive('3', 'Where is the property?');
    assert.equal(thread().handoff.messageId, '2');
    await integration.action(thread().id, { action: 'take-over' });
    await receive('4', 'Hello');
    assert.equal(sent.length, 0);
    const reply = { action: 'reply', text: 'I’ll review the lease and get back to you.', requestId: randomUUID() };
    await integration.action(thread().id, reply);
    await integration.action(thread().id, reply);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].text.body, reply.text);
    assert.equal(thread().messages.at(-1).delivery, 'accepted');

    await integration.action(thread().id, { action: 'resolve' });
    await receive('5', 'Hello');
    assert.equal(sent.length, 1);
    assert.equal(thread().handoff.status, 'waiting');
    await integration.action(thread().id, { action: 'take-over' });
    await integration.action(thread().id, { action: 'resolve' });
    await integration.action(thread().id, { action: 'resume' });
    await receive('6', 'Where is the property?');
    assert.equal(sent.length, 1);
    assert.equal(thread().handoff, null);
    assert.match(thread().draft.text, /Gardens/);
    assert.equal(store.snapshot().activity.filter(event => event.type === 'draft_prepared').length, 2);
    assert.ok(store.snapshot().activity.some(event => event.type === 'reply_sent' && event.actor === 'agent'));
    assert.ok(store.snapshot().activity.some(event => event.type === 'resolved'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('automatic WhatsApp replies match verified links, respect takeover and record sends', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-auto-reply-'));
  try {
    const store = await openStore(directory);
    const link = 'https://www.property24.com/for-sale/gardens/123';
    await store.update(workspace => {
      workspace.listings[0].property24Url = link;
      workspace.whatsappThreads.push({ id: 'existing-chat', sender, phoneId: whatsappEnv.WHATSAPP_PHONE_NUMBER_ID,
        contact: 'Example Buyer', listingId: '', handoff: null, messages: [{ id: 'older-message', direction: 'incoming',
          type: 'text', at: new Date(Date.now() - 60_000).toISOString(), text: 'Fictional personal message' }] });
    });
    const sent = [];
    const delays = [];
    let failSend = false;
    let modelAction = 'draft';
    const modelInputs = [];
    const brain = createBrain({ store, env: { OPENAI_API_KEY: 'fictional-key' },
      fetchResponse: async (_url, options) => {
        const request = JSON.parse(options.body);
        assert.match(request.instructions, /sent directly/);
        const input = JSON.parse(request.input);
        modelInputs.push(input);
        const text = input.incoming.text.includes('bedrooms') ? 'The listing has two bedrooms.' :
          'Yes, Example, it’s available! Would a viewing be helpful?';
        return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text',
          text: JSON.stringify({ action: modelAction, text }) }] }] });
      }
    });
    const integration = createWhatsApp({ store, env: whatsappEnv,
      delay: ms => new Promise(resolve => delays.push({ ms, resolve })),
      brain,
      fetchMessage: async (_url, options) => {
        sent.push(JSON.parse(options.body));
        if (failSend) throw new Error('Simulated lost connection');
        return Response.json({ messages: [{ id: 'sent-' + sent.length }] });
      }
    });
    const receive = (id, text, from) => integration.receive(...signed(incoming(id, text, from)));
    const thread = (from = sender) => store.snapshot().whatsappThreads.find(row => row.sender === from);
    const inquiry = 'Hey, is this property still available? ' + link + '?utm_source=whatsapp';

    const first = await receive('link-1', inquiry);
    assert.equal(sent.length, 0);
    assert.equal(thread().pendingReply.messageId, 'link-1');
    assert.ok(delays[0].ms > 4000 && delays[0].ms <= 5000);
    await receive('link-1', inquiry);
    assert.equal(delays.length, 1);
    delays.shift().resolve();
    await first.complete;
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, sender);
    assert.equal(sent[0].text.body, 'Yes, Example, it’s available! Would a viewing be helpful?');
    assert.equal(thread().messages.at(-1).delivery, 'accepted');
    assert.equal(store.snapshot().activity.at(-1).type, 'reply_sent');
    assert.equal(modelInputs.length, 1);
    assert.equal(modelInputs[0].listing.status, 'Active');
    assert.equal(modelInputs[0].firstName, 'Example');
    assert.deepEqual(modelInputs[0].recentMessages, []);
    assert.doesNotMatch(modelInputs[0].incoming.text, /property24\.com/);

    await integration.action(thread().id, { action: 'approve-ai' });
    const modelReply = await receive('beds', 'How many bedrooms does the flat have?');
    delays.shift().resolve();
    await modelReply.complete;
    assert.equal(modelInputs.length, 2);
    assert.ok(modelInputs[1].recentMessages.some(message => message.from === 'sylon'));
    assert.equal(sent[1].text.body, 'The listing has two bedrooms.');

    const takeover = await receive('takeover', inquiry);
    await integration.action(thread().id, { action: 'take-over' });
    delays.shift().resolve();
    await takeover.complete;
    assert.equal(sent.length, 2);
    await receive('lease', 'Can you send me the lease? ' + link);
    assert.equal(thread().handoff.urgent, true);
    assert.match(thread().draft.text, /review your request/);
    assert.equal(sent.length, 2);

    const unknown = '15550100002';
    await receive('unknown-property', 'Is this still available? https://www.property24.com/for-sale/other/999', unknown);
    assert.equal(thread(unknown).handoff.status, 'waiting');
    assert.equal(sent.length, 2);

    const failing = '15550100003';
    failSend = true;
    const uncertain = await receive('failed-send', inquiry, failing);
    delays.shift().resolve();
    await uncertain.complete;
    assert.equal(thread(failing).messages.at(-1).delivery, 'uncertain');
    assert.equal(thread(failing).handoff.title, 'Check WhatsApp reply');
    await receive('failed-send', inquiry, failing);
    assert.equal(sent.length, 3);

    const handedOff = '15550100005';
    modelAction = 'handoff';
    const review = await receive('model-handoff', inquiry, handedOff);
    delays.shift().resolve();
    await review.complete;
    assert.equal(thread(handedOff).handoff.status, 'waiting');
    assert.equal(sent.length, 3);

    const pending = '15550100004';
    await receive('before-restart', inquiry, pending);
    const reopened = await openStore(directory);
    const restored = createWhatsApp({ store: reopened, env: whatsappEnv, delay: async () => {},
      fetchMessage: async () => Response.json({ messages: [{ id: 'after-restart' }] }) });
    await restored.recover();
    const recovered = reopened.snapshot().whatsappThreads.find(row => row.sender === pending);
    assert.equal(recovered.messages.at(-1).id, 'after-restart');
    assert.match(recovered.messages.at(-1).text, /arrange a time to view/);
    await restored.recover();
    assert.equal(reopened.snapshot().whatsappThreads.find(row => row.sender === pending).messages.length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('overview ranks dated follow-ups and persists only prepared draft events', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-overview-'));
  let server;
  try {
    await writeFile(join(directory, 'workspace.json'), JSON.stringify({ listings: [], conversations: [] }));
    server = await launch(directory);
    // Logging a conversation records who logged it (F4); everything else on the overview must come from prepared drafts.
    const overview = async () => {
      const data = (await (await server.request('/api/workspace')).json()).overview;
      return { ...data, activity: data.activity.filter(row => row.type !== 'conversation_logged') };
    };
    const logged = async () => (await (await server.request('/api/workspace')).json()).overview.activity.filter(row => row.type === 'conversation_logged');
    assert.deepEqual(await overview(), { today: localDay(), followUps: [], followUpTotal: 0, dueTotal: 0, activity: [] });
    const dateAt = offset => {
      const date = new Date();
      date.setDate(date.getDate() + offset);
      return localDay(date);
    };
    const add = async (contact, followUp, nextAction = '') => {
      const result = await server.request('/api/conversations', 'POST', { contact, channel: 'Email', notes: 'Example conversation', followUp, nextAction });
      assert.equal(result.status, 201);
      return (await result.json()).record.id;
    };
    const later = await add('Later Contact', dateAt(2));
    const today = await add('Today Contact', dateAt(0), 'Confirm viewing');
    const newer = await add('Overdue Contact', dateAt(-1));
    const oldest = await add('Oldest Contact', dateAt(-4));
    await add('Undated Contact', '');
    const initial = await overview();
    assert.deepEqual(initial.followUps.map(row => [row.conversationId, row.priority]), [[oldest, 'overdue'], [newer, 'overdue'], [today, 'today'], [later, 'later']]);
    assert.deepEqual(initial.followUps[2], { conversationId: today, contact: 'Today Contact', nextAction: 'Confirm viewing', dueDate: dateAt(0), priority: 'today' });
    assert.deepEqual(initial.activity, []);
    assert.deepEqual((await logged()).map(row => [row.contact, row.channel, row.actorKind, row.actorId]).at(-1), ['Later Contact', 'Email', 'member', 'local']);
    assert.equal((await logged()).length, 5);
    const ask = async question => (await (await server.request('/api/assistant', 'POST', { question })).json());
    assert.equal((await ask('Summarize my workspace')).draftPrepared, false);
    assert.equal((await ask('Draft a reply for an unknown contact')).draftPrepared, false);
    assert.deepEqual((await overview()).activity, []);
    const draft = await ask('Draft a reply for Today Contact');
    assert.equal(draft.draftPrepared, true);
    assert.match(draft.answer, /^Draft for Today Contact/);
    // The agent's next step is a note above the message, never part of the text that may be sent.
    const [heading, message] = draft.answer.split('\n\n');
    assert.equal(heading, 'Draft for Today Contact\nNext step on record: Confirm viewing');
    assert.match(message, /^Hi Today, /);
    assert.doesNotMatch(message, /Confirm viewing/);
    const [event] = (await overview()).activity;
    assert.equal(event.type, 'draft_prepared');
    assert.equal(event.source, 'assistant');
    assert.equal(event.recordId, today);
    assert.equal(event.demo, false);
    assert.equal(new Date(event.createdAt).toISOString(), event.createdAt);
    await server.stop(); server = undefined;
    server = await launch(directory);
    assert.deepEqual((await overview()).activity, [event]);
    assert.equal((await logged()).length, 5, 'reading the overview logs nothing more');
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('pilot sign-in isolates accounts, records, photos, WhatsApp and exports', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-pilot-'));
  const configFile = join(directory, 'pilot-connections.json');
  const restoredDirectory = await mkdtemp(join(tmpdir(), 'sylon-restore-'));
  const registryFolder = join(directory, 'pilot');
  const operatorToken = randomUUID() + randomUUID();
  const password = 'Fictional pilot password';
  const operator = { Authorization: 'Bearer ' + operatorToken };
  const env = { ...whatsappEnv, SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operatorToken, SYLON_PUBLIC_ORIGIN: 'https://pilot.example.test', OPENAI_API_KEY: '' };
  let server;
  const credentials = (response, info) => ({
    cookie: response.headers.get('set-cookie').split(';')[0],
    'X-Sylon-Workspace': info.account.workspaceId
  });
  try {
    const legacy = { listings: [{ id: 'legacy', title: 'Private local record' }], conversations: [] };
    await writeFile(join(directory, 'workspace.json'), JSON.stringify(legacy));
    server = await launch(directory, env);
    const sessionPath = '/api/session';
    const workspacePath = '/api/workspace';
    assert.deepEqual(await (await server.request(sessionPath)).json(), { mode: 'pilot', account: null, expiresAt: null });
    const refused = await server.request(workspacePath);
    assert.equal(refused.status, 401);
    assert.equal(refused.headers.get('strict-transport-security'), 'max-age=31536000');
    assert.equal((await server.request('/api/assistant', 'POST', { question: 'List properties' })).status, 401);
    assert.equal((await server.request('/api/pilot/invites', 'POST', { email: 'first@example.test' })).status, 403);
    assert.equal((await server.request('/webhooks/whatsapp')).status, 404);
    const invite = async email => {
      const response = await server.request('/api/pilot/invites', 'POST', { email }, operator);
      assert.equal(response.status, 201);
      return response.json();
    };
    const firstInvite = await invite('First@Example.test');
    const secondInvite = await invite('second@example.test');
    const accept = (inviteToken, name) => server.request(sessionPath + '/accept-invite', 'POST', { token: inviteToken, name, password });
    const [first, replay] = await Promise.all([accept(firstInvite.token, 'First Agent'), accept(firstInvite.token, 'First Agent')]);
    const [acceptedFirst, refusedReplay] = first.ok ? [first, replay] : [replay, first];
    assert.equal(acceptedFirst.status, 200);
    assert.equal(refusedReplay.status, 400);
    const firstInfo = await acceptedFirst.json();
    assert.equal(firstInfo.account.email, 'first@example.test');
    assert.match(acceptedFirst.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
    const firstHeaders = credentials(acceptedFirst, firstInfo);
    assert.ok(Date.parse(firstInfo.expiresAt) > Date.now());
    const second = await accept(secondInvite.token, 'Second Agent');
    assert.equal(second.status, 200);
    const secondInfo = await second.json();
    let secondHeaders = credentials(second, secondInfo);
    const firstId = firstInfo.account.workspaceId;
    const secondId = secondInfo.account.workspaceId;
    assert.notEqual(firstId, secondId);
    assert.equal((await server.request(workspacePath, 'GET', undefined, { ...secondHeaders, 'X-Sylon-Workspace': firstId })).status, 401);

    for (const headers of [firstHeaders, secondHeaders]) {
      const workspace = await (await server.request(workspacePath, 'GET', undefined, headers)).json();
      assert.deepEqual(workspace.listings, []);
      assert.deepEqual(workspace.conversations, []);
      assert.deepEqual(workspace.whatsappThreads, []);
      assert.equal(workspace.whatsappStatus.configured, false);
    }
    const photo = { contentType: 'image/png', dataBase64: (await readFile('public/assets/sylon-white.png')).toString('base64') };
    const listing = { title: 'Private First Agent Listing', area: 'Cape Town', status: 'Active', price: 2500000, photo };
    const firstSave = await server.request('/api/listings', 'POST', listing, firstHeaders);
    assert.equal(firstSave.status, 201);
    const saved = (await firstSave.json()).listings[0];
    assert.equal((await server.request(saved.photo.url)).status, 401);
    assert.equal((await server.request(saved.photo.url, 'GET', undefined, firstHeaders)).status, 200);
    assert.equal((await server.request(saved.photo.url, 'GET', undefined, secondHeaders)).status, 404);
    assert.equal((await server.request('/api/listings/' + saved.id, 'PUT', listing, secondHeaders)).status, 404);
    assert.equal((await server.request('/api/conversations', 'POST', {
      contact: 'Second Agent Contact', channel: 'Email', notes: 'Fixture', listingId: saved.id
    }, secondHeaders)).status, 400);

    const question = { question: 'List active listings' };
    const firstAnswer = await (await server.request('/api/assistant', 'POST', question, firstHeaders)).json();
    const secondAnswer = await (await server.request('/api/assistant', 'POST', question, secondHeaders)).json();
    assert.equal(firstAnswer.mode, 'disconnected');
    assert.doesNotMatch(firstAnswer.answer, /Private First Agent Listing/);
    assert.doesNotMatch(secondAnswer.answer, /Private First Agent Listing/);
    const firstExport = '/api/workspaces/' + firstId + '/export';
    assert.equal((await server.request(firstExport)).status, 401);
    assert.equal((await server.request(firstExport, 'GET', undefined, secondHeaders)).status, 404);
    const ownExport = await server.request(firstExport, 'GET', undefined, firstHeaders);
    assert.equal(ownExport.status, 200);
    assert.match(ownExport.headers.get('content-disposition'), /attachment/);
    assert.equal((await ownExport.json()).listings[0].id, saved.id);
    assert.equal((await server.request('/api/listings', 'POST', listing, { ...secondHeaders, Origin: 'https://other.example.test' })).status, 403);

    assert.equal((await server.request(sessionPath + '/sign-out', 'POST', {}, secondHeaders)).status, 200);
    assert.equal((await server.request(workspacePath, 'GET', undefined, secondHeaders)).status, 401);
    assert.equal((await server.request(sessionPath + '/sign-in', 'POST', { email: 'second@example.test', password: 'incorrect test password' })).status, 401);
    const secondLogin = await server.request(sessionPath + '/sign-in', 'POST', { email: 'second@example.test', password });
    assert.equal(secondLogin.status, 200);
    secondHeaders = credentials(secondLogin, await secondLogin.json());

    await server.stop(); server = undefined;
    const registry = await readStored(registryFolder, 'accounts');
    const cookieHash = createHash('sha256').update(firstHeaders.cookie.split('=')[1]).digest('hex');
    registry.sessions.find(row => row.hash === cookieHash).expiresAt = Date.now() - 1000;
    const registryText = JSON.stringify(registry);
    assert.ok(!registryText.includes(password));
    assert.ok(!registryText.includes(firstInvite.token));
    await writeStored(registryFolder, 'accounts', registry);
    await writeFile(configFile, JSON.stringify({
      [firstId]: { WHATSAPP_PHONE_NUMBER_ID: '11111', WHATSAPP_APP_SECRET: whatsappEnv.WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN: 'test-first-verify' },
      [secondId]: { WHATSAPP_PHONE_NUMBER_ID: '22222', WHATSAPP_APP_SECRET: 'test-second-secret', WHATSAPP_VERIFY_TOKEN: 'test-second-verify' }
    }));
    const fixtureKey = 'sk-fictional-pilot-key';
    await writeFile(join(directory, 'openai-api-key'), fixtureKey, { mode: 0o600, flag: 'wx' });
    server = await launch(directory, { ...env, SYLON_PILOT_WHATSAPP_FILE: configFile });
    assert.equal((await server.request(workspacePath, 'GET', undefined, firstHeaders)).status, 401);
    const firstLogin = await server.request(sessionPath + '/sign-in', 'POST', { email: 'first@example.test', password });
    assert.equal(firstLogin.status, 200);
    const renewedFirst = credentials(firstLogin, await firstLogin.json());
    const [raw, signature] = signed(incoming('isolated-event', 'Please send the lease agreement.'));
    const webhook = (id, sig) => fetch(server.address + '/webhooks/whatsapp/' + id, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body: raw
    });
    assert.equal((await webhook(secondId, signature)).status, 403);
    assert.equal((await webhook(firstId, signature)).status, 200);
    assert.deepEqual((await (await server.request(workspacePath, 'GET', undefined, renewedFirst)).json()).whatsappThreads, []);
    const connect = { action: 'connect', dedicatedWorkNumber: true, noticeAccepted: true };
    assert.equal((await server.request('/api/whatsapp/connection', 'POST', { ...connect, dedicatedWorkNumber: false }, renewedFirst)).status, 400);
    assert.equal((await server.request('/api/whatsapp/connection', 'POST', connect, renewedFirst)).status, 200);
    const [freshRaw, freshSignature] = signed(incoming('verified-event', 'Please send the lease agreement.'));
    assert.equal((await fetch(server.address + '/webhooks/whatsapp/' + firstId, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': freshSignature }, body: freshRaw
    })).status, 200);
    const firstWorkspace = await (await server.request(workspacePath, 'GET', undefined, renewedFirst)).json();
    const secondWorkspace = await (await server.request(workspacePath, 'GET', undefined, secondHeaders)).json();
    assert.equal(firstWorkspace.brainStatus.connected, false);
    assert.equal(firstWorkspace.whatsappThreads.length, 1);
    assert.deepEqual(secondWorkspace.whatsappThreads, []);
    const firstHistory = await (await server.request('/api/activity', 'GET', undefined, renewedFirst)).json();
    const secondHistory = await (await server.request('/api/activity', 'GET', undefined, secondHeaders)).json();
    assert.ok(firstHistory.items.some(event => event.type === 'handoff'));
    assert.deepEqual(secondHistory.items, []);
    const privateEvent = await server.request('/api/calendar', 'POST',
      { title: 'Private viewing', date: '2026-11-11', time: '09:00', duration: 30, kind: 'Viewing', status: 'Scheduled' }, renewedFirst);
    assert.equal(privateEvent.status, 201);
    const eventId = (await privateEvent.json()).record.id;
    assert.equal((await server.request('/api/calendar/' + eventId + '.ics', 'GET', undefined, secondHeaders)).status, 404);

    assert.equal(firstWorkspace.whatsappStatus.configured, true);
    assert.equal(firstWorkspace.whatsappStatus.connected, true);
    assert.ok(firstWorkspace.whatsappStatus.lastReceivedAt);
    assert.equal(firstWorkspace.whatsappStatus.autoReply, false);
    const threadPath = '/api/whatsapp/threads/' + firstWorkspace.whatsappThreads[0].id;
    assert.equal((await server.request(threadPath, 'POST', { action: 'take-over' }, secondHeaders)).status, 404);
    assert.equal((await server.request(threadPath, 'POST', { action: 'take-over' }, renewedFirst)).status, 200);

    assert.equal((await server.request('/api/pilot/accounts', 'GET', undefined, secondHeaders)).status, 403);
    const roster = await (await server.request('/api/pilot/accounts', 'GET', undefined, operator)).json();
    assert.deepEqual(roster.accounts.find(row => row.id === firstInfo.account.id), { ...firstInfo.account, revokedAt: null });
    const revokePath = '/api/pilot/accounts/' + firstInfo.account.id + '/revoke';
    assert.equal((await server.request(revokePath, 'POST', {}, secondHeaders)).status, 403);
    assert.equal((await server.request(revokePath, 'POST', {}, operator)).status, 200);
    assert.equal((await server.request(workspacePath, 'GET', undefined, renewedFirst)).status, 401);
    assert.equal((await server.request(sessionPath + '/sign-in', 'POST', { email: 'first@example.test', password })).status, 401);
    assert.equal((await webhook(firstId, signature)).status, 404);
    assert.equal((await server.request(workspacePath, 'GET', undefined, secondHeaders)).status, 200);
    assert.deepEqual(await readStored(directory, 'workspace'), legacy);

    await server.stop(); server = undefined;
    await cp(directory, restoredDirectory, { recursive: true });
    server = await launch(restoredDirectory, { ...env, SYLON_PUBLIC_ORIGIN: '' });
    assert.equal((await server.request(workspacePath, 'GET', undefined, renewedFirst)).status, 401);
    const localWorkspace = await (await server.request(workspacePath, 'GET', undefined, secondHeaders)).json();
    // Restoring a legacy key does not opt the new cost-capped cloud assistant in.
    assert.equal(localWorkspace.brainStatus.connected, false);
    assert.equal(localWorkspace.brainStatus.hosted, true);
    const restoredAnswer=await (await server.request('/api/assistant','POST',{question:'Summarise this workspace'},secondHeaders)).json();
    assert.equal(restoredAnswer.mode,'disconnected');
    assert.ok(!JSON.stringify(localWorkspace).includes(fixtureKey));
  } finally {
    if (server) await server.stop();
    await rm(restoredDirectory, { recursive: true, force: true });
    await rm(directory, { recursive: true, force: true });
  }
});

test('agenda writes, iCalendar export and Johannesburg activity filters work together', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-agenda-history-'));
  let server;
  try {
    const store = await openStore(directory);
    await store.update(state => {
      state.activity = [
        { id: 'before', type: 'draft_prepared', source: 'whatsapp', recordId: 'one', contact: 'Example Buyer', createdAt: '2026-11-10T21:59:00Z' },
        { id: 'after', type: 'reply_delivered', source: 'whatsapp', recordId: 'two', contact: 'Other Buyer', createdAt: '2026-11-10T22:00:00Z' }
      ];
    });
    server = await launch(directory);
    const appointment = { title: 'Viewing, unit 4', date: '2026-11-11', time: '09:30', duration: 45, kind: 'Viewing', status: 'Scheduled', listingId: 'demo-1' };
    assert.equal((await server.request('/api/calendar', 'POST', { ...appointment, time: '24:30' })).status, 400);
    const created = await server.request('/api/calendar', 'POST', appointment);
    assert.equal(created.status, 201);
    const { record } = await created.json();
    assert.equal(record.listingId, 'demo-1');
    const icsPath = '/api/calendar/' + record.id + '.ics';
    const ics = await server.request(icsPath);
    assert.equal(ics.status, 200);
    const text = await ics.text();
    assert.match(text, /DTSTART:20261111T073000Z/);
    assert.match(text, /DTEND:20261111T081500Z/);
    assert.ok(text.includes('SUMMARY:Viewing\\, unit 4'));
    const updated = await server.request('/api/calendar/' + record.id, 'PUT', { ...appointment, time: '10:00', status: 'Cancelled' }, { 'If-Match': '"' + record.version + '"' });
    assert.equal(updated.status, 200);
    assert.match(await (await server.request(icsPath)).text(), /STATUS:CANCELLED/);

    const day = 'from=2026-11-11&to=2026-11-11';
    const history = await (await server.request('/api/activity?' + day)).json();
    assert.deepEqual(history.items.map(event => event.id), ['after']);
    const exportResponse = await server.request('/api/activity.csv?' + day);
    assert.match(exportResponse.headers.get('content-type'), /text\/csv/);
    const exported = await exportResponse.text();
    assert.match(exported, /reply_delivered/);
    assert.doesNotMatch(exported, /Example Buyer|Other Buyer|draft_prepared/);
    assert.equal((await server.request('/api/activity?from=2026-02-30')).status, 400);
    const empty = await (await server.request('/api/activity.csv?from=2026-12-01')).text();
    assert.equal(empty.trim().split('\r\n').length, 1);
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('pilot intake, delivery history and exclusion protect fictional work chats', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-work-intake-'));
  try {
    const store = await openStore(directory);
    const integration = createWhatsApp({ store, pilot: true, env: whatsappEnv,
      fetchMessage: async () => Response.json({ messages: [{ id: 'example-outbound' }] }) });
    const receive = (id, text) => integration.receive(...signed(incoming(id, text)));
    await receive('unapproved', 'Personal message before consent');
    assert.deepEqual(store.snapshot().whatsappThreads, []);
    await integration.configure({ action: 'connect', dedicatedWorkNumber: true, noticeAccepted: true });
    assert.equal(integration.connectionStatus(store.snapshot()).autoReply, false);
    await receive('buyer', 'Please send the lease agreement.');
    const id = store.snapshot().whatsappThreads[0].id;
    await integration.action(id, { action: 'take-over' });
    await integration.action(id, { action: 'reply', text: 'I will review the details.', requestId: '11111111-1111-4111-8111-111111111111' });
    assert.equal(store.snapshot().whatsappThreads[0].messages.at(-1).delivery, 'accepted');
    const outcome = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: whatsappEnv.WHATSAPP_PHONE_NUMBER_ID }, statuses: [{ id: 'example-outbound', status: 'delivered' }]
    } }] }] };
    await integration.receive(...signed(outcome));
    await integration.receive(...signed(outcome));
    assert.equal(store.snapshot().whatsappThreads[0].messages.at(-1).delivery, 'delivered');
    assert.equal(store.snapshot().activity.filter(event => event.type === 'reply_delivered').length, 1);
    await integration.action(id, { action: 'exclude-chat' });
    await receive('private', 'Personal message after exclusion');
    assert.deepEqual(store.snapshot().whatsappThreads[0].messages, []);
    assert.equal(store.snapshot().whatsappThreads[0].excluded, true);
    assert.deepEqual(store.snapshot().activity, []);
    await integration.configure({ action: 'disconnect' });
    assert.equal(integration.connectionStatus(store.snapshot()).connected, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('agency invitations, roles and switching preserve separate personal workspaces', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-agency-'));
  const operatorToken = randomUUID() + randomUUID();
  const env = { SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operatorToken, OPENAI_API_KEY: '', SYLON_PILOT_WHATSAPP_FILE: '' };
  const password = 'Fictional agency password';
  let server;
  try {
    server = await launch(directory, env);
    async function call(path, method, body, headers, status = 200) {
      const response = await server.request('/api/' + path, method, body, headers);
      assert.equal(response.status, status, await response.clone().text());
      return response;
    }
    async function newAccount(email, name, token) {
      const invite = token ? { token } : await (await call('pilot/invites', 'POST', { email }, { Authorization: 'Bearer ' + operatorToken }, 201)).json();
      const response = await call('session/accept-invite', 'POST', { name, password, token: invite.token });
      const info = await response.json();
      return { info, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': info.workspace.id } };
    }
    const owner = await newAccount('owner@example.test', 'Owner');
    const agent = await newAccount('agent@example.test', 'Agent');
    const ownerPersonal = owner.info.workspace.id;
    const agentPersonal = agent.info.workspace.id;
    await call('people', 'POST', { name: 'Personal contact' }, owner.headers, 201);
    await call('agency', 'POST', { action: 'create', name: 'Fictional agency' }, owner.headers, 201);
    await call('workspace', 'GET', undefined, owner.headers, 401);
    const agencySession = await (await call('session', 'GET', undefined, { Cookie: owner.headers.Cookie })).json();
    const agencyId = agencySession.workspace.id;
    owner.headers['X-Sylon-Workspace'] = agencyId;
    assert.notEqual(ownerPersonal, agencyId);
    assert.equal((await (await call('people', 'GET', undefined, owner.headers)).json()).total, 0);
    await call('session/workspace', 'POST', { id: agencyId }, agent.headers, 404);

    const invite = await (await call('agency/invites', 'POST', { email: 'agent@example.test' }, owner.headers, 201)).json();
    const another = await newAccount('other@example.test', 'Other');
    await call('session/join-agency', 'POST', { token: invite.token }, another.headers, 400);
    await call('session/join-agency', 'POST', { token: invite.token }, agent.headers);
    agent.headers['X-Sylon-Workspace'] = agencyId;
    await call('session/join-agency', 'POST', { token: invite.token }, agent.headers, 400);
    const shared = await (await call('people', 'POST', { name: 'Agency contact', ownerId: owner.info.account.id }, owner.headers, 201)).json();
    assert.equal((await (await call('people/' + shared.id, 'GET', undefined, agent.headers)).json()).contact.name, 'Agency contact');
    await call('people/' + shared.id, 'GET', undefined, another.headers, 404);
    await call('people/' + shared.id, 'PUT', { name: 'Unapproved change' }, agent.headers, 403);
    await call('people.csv', 'GET', undefined, agent.headers, 403);
    await call('agency/invites', 'POST', { email: 'other@example.test' }, agent.headers, 403);
    await call('agency', 'POST', { action: 'save-team', name: 'Sales', memberIds: [agent.info.account.id] }, owner.headers);
    const memberView = await (await call('agency', 'GET', undefined, agent.headers)).json();
    assert.equal(memberView.agency.teams[0].name, 'Sales');
    assert.equal(memberView.agency.members.find(row => row.id === owner.info.account.id).email, undefined);

    const newInvite = await (await call('agency/invites', 'POST', { email: 'new@example.test' }, owner.headers, 201)).json();
    const replacement = await (await call('agency/invites', 'POST', { email: 'new@example.test' }, owner.headers, 201)).json();
    await call('session/accept-invite', 'POST', { token: newInvite.token, name: 'New', password }, undefined, 400);
    const newMember = await newAccount('new@example.test', 'New', replacement.token);
    assert.equal(newMember.info.workspace.id, agencyId);
    await call('agency', 'POST', { action: 'remove-member', id: agent.info.account.id }, owner.headers);
    await call('people', 'GET', undefined, agent.headers, 401);
    const agentLogin = await call('session/sign-in', 'POST', { email: 'agent@example.test', password });
    assert.equal((await agentLogin.json()).workspace.id, agentPersonal);
    await call('session/workspace', 'POST', { id: ownerPersonal }, owner.headers);
    owner.headers['X-Sylon-Workspace'] = ownerPersonal;
    assert.equal((await (await call('people', 'GET', undefined, owner.headers)).json()).items[0].name, 'Personal contact');
    await server.stop(); server = undefined;
    server = await launch(directory, env);
    assert.equal((await (await call('people', 'GET', undefined, newMember.headers)).json()).items[0].name, 'Agency contact');
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('People links legacy conversations, previews repeatable CSV imports and preserves links through a merge', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-people-'));
  let server;
  try {
    const original = {
      listings: [{ id: 'old-listing', title: 'Fixture listing', area: 'Cape Town', price: 2500000, status: 'Active' }],
      conversations: [
        { id: 'old-thread', contact: 'Same name', listingId: 'old-listing', channel: 'Email', notes: 'Original notes', updatedAt: '2026-11-10T09:00:00Z' },
        { id: 'other-thread', contact: 'Same name', listingId: '', channel: 'Phone', notes: 'Different person', updatedAt: '2026-11-10T11:00:00Z' }
      ],
      calendar: [{ id: 'old-appointment', conversationId: 'old-thread', date: '2026-11-11', time: '12:00', title: 'Existing appointment', status: 'Scheduled' }]
    };
    const path = join(directory, 'workspace.json');
    await writeFile(path, JSON.stringify(original));
    server = await launch(directory);
    async function call(path, method = 'GET', data, status = 200, headers) {
      const response = await server.request('/api/' + path, method, data, headers);
      assert.equal(response.status, status, await response.clone().text());
      return response;
    }
    const migrated = await (await call('people?q=Same+name')).json();
    assert.equal(migrated.total, 2);
    assert.deepEqual(await readStored(directory, 'workspace'), original);
    const old = await (await call('people/legacy-old-thread')).json();
    assert.equal(old.conversations[0].id, 'old-thread');
    assert.equal(old.listings[0].id, 'old-listing');
    assert.equal(old.appointments[0].id, 'old-appointment');
    const csv = 'Full name,Telephone,Email\r\n"Zoë, Fixture",082 123 4567,zoe@example.test\r\nDuplicate,+27821234567,second@example.test\r\nInvalid,,not-an-email';
    const columns = { name: 0, phone: 1, email: 2 };
    const preview = await (await call('people/import', 'POST', { csv, columns })).json();
    assert.deepEqual(preview.rows.map(row => row.status), ['ready', 'duplicate', 'invalid']);
    assert.equal((await (await call('people/import', 'POST', { csv, columns, commit: true })).json()).added, 1);
    assert.equal((await (await call('people/import', 'POST', { csv, columns, commit: true })).json()).added, 0);
    const search = await (await call('people?q=0821234567')).json();
    assert.equal(search.items[0].name, 'Zoë, Fixture');
    const primaryId = search.items[0].id;
    const updated = await (await call('people/' + primaryId, 'PUT', { customFields: [{ name: 'Budget', type: 'number', value: 2500000 }] })).json();
    await call('people/' + primaryId, 'PUT', { name: 'Stale change' }, 412, { 'If-Match': '"' + old.version + '"' });
    await call('people/merge', 'POST', { primaryId, duplicateId: old.contact.id, primaryVersion: updated.version, duplicateVersion: old.version });
    const merged = await (await call('people/' + primaryId)).json();
    assert.equal(merged.conversations[0].id, 'old-thread');
    assert.equal(merged.appointments[0].id, 'old-appointment');
    assert.equal(merged.contact.customFields[0].value, 2500000);
    await call('people/bulk', 'POST', { ids: [primaryId], action: 'stage', value: 'Client' });
    const exportResponse = await call('people.csv?stage=Client');
    assert.match(await exportResponse.text(), /"Zoë, Fixture","zoe@example.test","\(\+27\) 82 123 4567","Client"/);
    const archived = await (await call('people/' + primaryId, 'POST', { action: 'archive' })).json();
    assert.equal((await (await call('people?q=Zoë')).json()).total, 0);
    assert.equal((await (await call('people?q=Zoë&archived=1')).json()).items[0].id, primaryId);
    const archivedProfile = await (await call('people/' + primaryId)).json();
    assert.equal(archived.version, archivedProfile.version);
    assert.equal(archivedProfile.conversations[0].id, 'old-thread');
    await call('people/' + primaryId, 'POST', { action: 'restore' }, 412, { 'If-Match': '"' + merged.version + '"' });
    await call('people/' + primaryId, 'POST', { action: 'restore' }, 200, { 'If-Match': '"' + archived.version + '"' });
    await server.stop(); server = undefined;
    server = await launch(directory);
    assert.equal((await (await call('people/' + primaryId)).json()).conversations[0].id, 'old-thread');
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('lead sources route concurrently, preserve source attribution and keep previews read-only', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-lead-routing-'));
  const fixture = await setupLeadAgency(directory);
  const { server, owner, agents, teamId, api, workspaceId } = fixture;
  try {
    const listing = await api('listings', 'POST', { title: 'Fixture Sea Point home', area: 'Sea Point, Cape Town', price: 3000000, status: 'Active' }, owner, 201);
    const settings = await api('leads/settings', 'POST', {
      action: 'save-source', kind: 'website', label: 'Cape Town enquiries', listingId: listing.listings[0].id, responseMinutes: 20,
      fallback: { mode: 'queue' }, rules: [
        { id: 'qualified', label: 'Qualified buyers', enabled: true, territory: 'Sea Point', type: 'Buyer', minPrice: 2500000, distribution: { mode: 'rotation', teamId } },
        { id: 'second', label: 'All other buyers', enabled: true, type: 'Buyer', distribution: { mode: 'agent', agentId: owner.id } }
      ]
    }, owner);
    const id = settings.source.id;
    const preview = await api('leads/preview', 'POST', { sourceId: id, type: 'Buyer' }, owner);
    assert.equal(preview.reason, 'Rule · Qualified buyers');
    assert.equal((await api('leads', 'GET', undefined, owner)).count.open, 0);
    const formPath = '/lead-form/' + workspaceId + '/' + id;
    const info = await (await server.request(formPath + '/info')).json();
    assert.deepEqual(info, { label: 'Cape Town enquiries', listing: 'Fixture Sea Point home' });
    const submit = (externalId, email, consent = true) => server.request(formPath, 'POST', {
      externalId, email, consent, name: 'Fictional Buyer', type: 'Buyer', message: 'Fixture viewing enquiry',
      campaign: { source: 'newsletter', medium: 'email', campaign: 'spring' }
    });
    const [a, b] = await Promise.all([submit('a', 'first@example.test'), submit('b', 'second@example.test')]);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.deepEqual(await a.json(), { received: true });
    assert.equal((await submit('a', 'first@example.test')).status, 200);
    assert.equal((await submit('invalid-consent', 'third@example.test', false)).status, 400);
    const result = await api('leads', 'GET', undefined, owner);
    assert.equal(result.total, 2);
    assert.deepEqual(new Set(result.leads.map(row => row.ownerId)), new Set(agents.map(row => row.id)));
    assert.ok(result.leads.some(row => row.ownerId === preview.ownerId));
    for (const lead of result.leads) {
      assert.equal(lead.campaign.campaign, 'spring');
      assert.equal(lead.consent.contactAboutEnquiry, true);
      assert.equal(lead.consent.tracking, false);
      assert.equal(lead.listingMatch, 'Source listing');
    }
    const [firstAgent, secondAgent] = agents;
    assert.equal((await api('leads', 'GET', undefined, firstAgent)).total, 1);
    const otherLead = result.leads.find(row => row.ownerId === secondAgent.id);
    await api('leads/' + otherLead.id, 'GET', undefined, firstAgent, 404);
    await api('leads/settings', 'GET', undefined, firstAgent, 403);
    const source = (await api('leads/settings', 'GET', undefined, owner)).sources.find(row => row.id === id);
    assert.equal(source.health.duplicates, 1);
    assert.equal(source.health.failed, 1);
    assert.equal(source.health.received, 2);
    assert.equal(source.keyHash, undefined);

    const original = result.leads.find(row => row.email === 'first@example.test');
    const extra = await submit('second-enquiry', 'first@example.test');
    assert.equal(extra.status, 201);
    const history = await api('people/' + original.contactId, 'GET', undefined, owner);
    assert.equal(history.leads.length, 2);
    assert.deepEqual(history.leadAttribution, { first: 'Cape Town enquiries', latest: 'Cape Town enquiries' });

    const path = 'leads/' + otherLead.id;
    await api(path, 'POST', { action: 'delete' }, firstAgent, 404);
    const booking = await api('calendar', 'POST', {
      title: 'Viewing linked to a lead', date: '2099-01-20', time: '14:00', duration: 45,
      kind: 'Viewing', status: 'Scheduled', leadId: otherLead.id
    }, secondAgent, 201);
    const appointmentId = booking.record.id;
    assert.equal(booking.record.leadId, otherLead.id);
    const { lead: deleted } = await api(path, 'POST', { action: 'delete' }, secondAgent);
    assert.ok(deleted.deletedAt);
    assert.equal((await api('leads', 'GET', undefined, secondAgent)).leads.some(row => row.id === deleted.id), false);
    assert.equal((await api('leads?filter=deleted', 'GET', undefined, firstAgent)).total, 0);
    assert.equal((await api('leads?filter=deleted', 'GET', undefined, secondAgent)).leads[0].id, deleted.id);
    await api(path, 'POST', { action: 'worked' }, secondAgent, 404);
    await api(path, 'POST', { action: 'restore', deletedAt: 'wrong' }, secondAgent, 409);
    const kept = (await api('calendar/' + appointmentId, 'GET', undefined, secondAgent)).row;
    assert.equal(kept.leadId, '');
    const { lead: restored } = await api(path, 'POST', { action: 'restore', deletedAt: deleted.deletedAt }, secondAgent);
    assert.equal(restored.deletedAt, undefined);
    assert.equal(restored.status, 'open');
    assert.equal((await api('calendar/' + appointmentId, 'GET', undefined, secondAgent)).row.leadId, deleted.id);
    assert.deepEqual((await api('calendar?from=2099-01-01&to=2099-01-31', 'GET', undefined, secondAgent)).rows.map(row => row.id), [appointmentId]);
  } finally { await server.stop(); await rm(directory, { recursive: true, force: true }); }
});

async function setupLeadAgency(directory) {
  const operator = randomUUID() + randomUUID();
  const env = { SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, OPENAI_API_KEY: '', SYLON_PILOT_WHATSAPP_FILE: '' };
  let server = await launch(directory, env);
  const call = (path, method, body, headers) => server.request('/api/' + path, method, body, headers);
  const api = async (path, method, body, account, code = 200) => {
    const response = await call(path, method, body, account?.headers);
    assert.equal(response.status, code, await response.clone().text());
    return response.json();
  };
  async function accept(token, name) {
    const response = await call('session/accept-invite', 'POST', { name, token, password: 'Fictional fixture password' });
    assert.equal(response.status, 200);
    const { account, workspace } = await response.json();
    return { id: account.id, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': workspace.id } };
  }
  try {
    const invitation = await api('pilot/invites', 'POST', { email: 'agency-owner@example.test' }, { headers: { Authorization: 'Bearer ' + operator } }, 201);
    const owner = await accept(invitation.token, 'Agency Owner');
    await api('agency', 'POST', { action: 'create', name: 'Fictional Agency' }, owner, 201);
    const info = await api('session', 'GET', undefined, { headers: { Cookie: owner.headers.Cookie } });
    const workspaceId = info.workspace.id;
    owner.headers['X-Sylon-Workspace'] = workspaceId;
    const agents = [];
    for (const name of ['Amara', 'Noah', 'Mia']) {
      const invite = await api('agency/invites', 'POST', { email: name.toLowerCase() + '@example.test' }, owner, 201);
      agents.push(await accept(invite.token, name));
    }
    const { agency } = await api('agency', 'POST', { action: 'save-team', name: 'Sales', memberIds: agents.slice(0, 2).map(row => row.id) }, owner);
    return { owner, agents: agents.slice(0, 2), outsider: agents[2], teamId: agency.teams[0].id, workspaceId, api, env,
      get server() { return server; }, set server(value) { server = value; } };
  } catch (error) {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

test('a shared lead can only be claimed once and deadlines survive a server restart', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-lead-claims-'));
  const fixture = await setupLeadAgency(directory);
  const { owner, agents, outsider, teamId, api, workspaceId, env } = fixture;
  try {
    const availability = agentId => ({ action: 'availability', agentId, enabled: false, days: [], start: '08:00', end: '17:00' });
    await api('leads/settings', 'POST', availability(agents[0].id), owner);
    await api('leads/settings', 'POST', availability(agents[1].id), owner);
    const config = {
      action: 'save-source', id: 'manual', label: 'Manual enquiry', responseMinutes: 5,
      fallback: { mode: 'agent', agentId: owner.id },
      rules: [{ id: 'sales-pool', label: 'Sales pool', distribution: { mode: 'pool', teamId, minutes: 1, fallback: { mode: 'agent', agentId: owner.id } } }]
    };
    await api('leads/settings', 'POST', config, owner);
    const preview = await api('leads/preview', 'POST', { sourceId: 'manual' }, owner);
    assert.equal(preview.ownerId, owner.id);
    assert.match(preview.reason, /no available agent/);
    for (const agent of agents) {
      await api('leads/settings', 'POST', { action: 'availability', agentId: agent.id, enabled: true }, owner);
    }
    const lead = await api('leads', 'POST', { externalId: 'claim-1', name: 'Claim fixture', type: 'Buyer' }, owner, 201);
    await api('leads/' + lead.id, 'GET', undefined, outsider, 404);
    await api('leads/' + lead.id, 'POST', { action: 'claim' }, outsider, 404);
    const claims = await Promise.all(agents.map(agent => fixture.server.request('/api/leads/' + lead.id, 'POST', { action: 'claim' }, agent.headers)));
    assert.deepEqual(claims.map(response => response.status).sort(), [200, 409]);
    const winner = agents[claims.findIndex(response => response.ok)];
    await api('leads/' + lead.id, 'POST', { action: 'release' }, winner);
    assert.ok((await api('leads/' + lead.id, 'GET', undefined, owner)).lead.pool);

    await fixture.server.stop(); fixture.server = null;
    const folder = join(directory, 'pilot', 'workspaces', workspaceId);
    const state = await readStored(folder, 'workspace');
    const persisted = state.leads.find(row => row.id === lead.id);
    const overdue = new Date(Date.now() - 1000).toISOString();
    persisted.pool.claimUntil = overdue;
    persisted.responseDueAt = overdue;
    await writeStored(folder, 'workspace', state);
    fixture.server = await launch(directory, env);
    const recovered = await api('leads/' + lead.id, 'GET', undefined, owner);
    assert.equal(recovered.lead.ownerId, owner.id);
    assert.equal(recovered.lead.pool, null);
    assert.ok(recovered.lead.escalatedAt);
    assert.equal(recovered.lead.history.filter(row => row.action === 'fallback').length, 1);
    const secondRead = await api('leads/' + lead.id, 'GET', undefined, owner);
    assert.equal(secondRead.lead.history.filter(row => row.action === 'overdue').length, 1);
    await api('leads/' + lead.id, 'POST', { action: 'worked' }, owner);
    assert.equal((await api('leads?filter=overdue', 'GET', undefined, owner)).total, 0);
  } finally { if (fixture.server) await fixture.server.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('website activity requires registered consent and authorised email delivery is reviewable', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-lead-connectors-'));
  const server = await launch(directory);
  try {
    const request = (path, method, body, key) => server.request(path, method, body, key ? { Authorization: 'Bearer ' + key } : {});
    async function expect(path, method, body, code = 200, key) {
      const response = await request(path, method, body, key);
      assert.equal(response.status, code, await response.clone().text());
      return response.json();
    }
    const settings = '/api/leads/settings';
    const create = async (kind, label, extra) => {
      const { source } = await expect(settings, 'POST', { action: 'save-source', kind, label, ...extra });
      const { key } = await expect(settings, 'POST', { action: 'rotate-key', sourceId: source.id });
      return { id: source.id, path: '/webhooks/leads/demo/' + source.id, key };
    };
    const person = await expect('/api/people', 'POST', { name: 'Registered fixture', emails: ['registered@example.test'] }, 201);
    const website = await create('website', 'Fixture site', { listingId: 'demo-1' });
    const viewed = { kind: 'property_viewed', contactId: person.id, subject: 'registered-user', listingId: 'demo-2', externalId: 'view-1' };
    await expect(website.path, 'POST', viewed, 403);
    await expect(website.path, 'POST', viewed, 403, website.key);
    const consent = { kind: 'consent', allowed: true, contactId: person.id, subject: 'registered-user', externalId: 'consent-1' };
    await expect(website.path, 'POST', consent, 201, website.key);
    const accepted = await expect(website.path, 'POST', viewed, 201, website.key);
    assert.equal((await expect(website.path, 'POST', viewed, 200, website.key)).id, accepted.id);
    const activity = await expect('/api/leads/' + accepted.id, 'GET');
    assert.equal(activity.lead.listingId, 'demo-2');
    assert.equal(activity.lead.consent.tracking, true);
    await expect(website.path, 'POST', { ...consent, allowed: false, externalId: 'revoke-1' }, 201, website.key);
    await expect(website.path, 'POST', { ...viewed, externalId: 'view-2' }, 403, website.key);
    await expect(website.path, 'POST', { ...consent, externalId: 'stale-consent', occurredAt: new Date(Date.now() - 60_000).toISOString() }, 201, website.key);
    await expect(website.path, 'POST', { ...viewed, externalId: 'view-3' }, 403, website.key);
    assert.equal((await expect('/api/people/' + person.id, 'GET')).leads[0].kind, 'property_viewed');

    await expect(settings, 'POST', { action: 'save-source', kind: 'portal', label: 'Unapproved feed' }, 400);
    const forwarded = await create('email', 'Forwarded enquiries');
    await expect(forwarded.path, 'POST', { externalId: 'unknown-format', text: 'An unfamiliar notification with no enquiry fields.' }, 201, forwarded.key);
    const parsed = await expect(forwarded.path, 'POST', {
      externalId: 'valid-forward', text: 'Name: Fictional Buyer\nEmail: buyer@example.test\nListing ID: demo-1\nEnquiry type: Buyer\nMessage: Can I book a viewing?'
    }, 201, forwarded.key);
    assert.equal((await expect('/api/leads/' + parsed.id, 'GET')).lead.listingId, 'demo-1');
    const queue = await expect('/api/leads?filter=review', 'GET');
    assert.ok(queue.leads.some(row => row.reviewReason === 'Unrecognised or incomplete forwarded enquiry'));
    const { key: replacement } = await expect(settings, 'POST', { action: 'rotate-key', sourceId: forwarded.id });
    assert.notEqual(replacement, forwarded.key);
    await expect(forwarded.path, 'POST', { externalId: 'invalid-old-key', text: 'Example' }, 403, forwarded.key);
  } finally { await server.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('a forwarded email creates one lead and a recorded reply stops its follow-up', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-forwarded-email-'));
  const fixture = await setupLeadAgency(directory);
  const { owner, agents: [agent, other], api } = fixture;
  try {
    const config = { name: 'Forwarded enquiry follow-up', trigger: 'lead-arrived', conditions: { source: 'Forwarded email' },
      stopOnReply: true, steps: [{ kind: 'draft', channel: 'Email', text: 'Thanks for your enquiry.', delay: 0 },
        { kind: 'task', text: 'Follow up if there is no reply', delay: 60 }] };
    await api('workflows', 'POST', { action: 'publish', config }, owner);
    const message = { text: 'Name: Fictional Buyer\nEmail: sample@example.test\nEnquiry type: Buyer\nMessage: I would like to book a viewing.' };
    await api('leads/forwarded-email', 'POST', message, agent, 403);
    const first = await api('leads/forwarded-email', 'POST', message, owner, 201);
    const repeat = await api('leads/forwarded-email', 'POST', { text: message.text.replaceAll('\n', '\r\n') }, owner);
    assert.equal(repeat.id, first.id);
    assert.equal(repeat.duplicate, true);
    const { lead } = await api('leads/' + first.id, 'GET', undefined, owner);
    assert.equal(lead.channel, 'email');
    assert.ok(lead.contactId);
    await api('leads/' + first.id, 'POST', { action: 'assign', ownerId: agent.id }, owner);
    const query = 'workflow-runs?lead=' + first.id;
    const runs = (await api(query, 'GET', undefined, owner)).rows;
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, 'pending');
    assert.equal(runs[0].history[0].channel, 'Email');
    assert.equal(runs[0].history[0].status, 'draft');
    await api('leads/' + first.id, 'POST', { action: 'log-email-reply' }, other, 404);
    await api('leads/' + first.id, 'POST', { action: 'log-email-reply' }, agent);
    const stopped = (await api(query, 'GET', undefined, owner)).rows[0];
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.history[0].review, 'superseded');
    assert.equal(stopped.history.at(-1).reason, 'The contact replied');
    assert.equal((await api('tasks', 'GET', undefined, owner)).rows.length, 0);
    const unfamiliar = await api('leads/forwarded-email', 'POST', { text: 'Fictional unrecognised enquiry' }, owner, 201);
    const review = (await api('leads/' + unfamiliar.id, 'GET', undefined, owner)).lead;
    assert.match(review.reviewReason, /incomplete forwarded enquiry/);
    assert.equal(review.message, 'Fictional unrecognised enquiry');
    assert.equal((await api('workflow-runs?lead=' + unfamiliar.id, 'GET', undefined, owner)).rows.length, 0);
  } finally {
    if (fixture.server) await fixture.server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('approved WhatsApp intake replays once and exclusion removes captured enquiries', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-whatsapp-leads-'));
  let server;
  try {
    const workspace = await openStore(directory);
    await workspace.update(next => {
      next.whatsappThreads.push({ id: 'work-thread', phoneId: '123', sender: '27821112233', contact: 'WhatsApp fixture', listingId: 'demo-1',
        messages: [{ id: 'message-1', direction: 'incoming', text: 'Fictional private message', at: new Date().toISOString() }] });
      next.whatsappThreads.push({ id: 'filed-thread', phoneId: '123', sender: '27821112244', contact: 'Filed fixture', listingId: 'demo-1', brainAccess: 'approved',
        messages: [{ id: 'message-2', direction: 'incoming', text: 'Another fictional message', at: new Date().toISOString() }] });
    });
    server = await launch(directory);
    const capture = () => server.request('/api/leads/whatsapp', 'POST', { threadIds: ['work-thread'] });
    assert.equal((await capture()).status, 400);
    assert.equal((await server.request('/api/whatsapp/threads/work-thread', 'POST', { action: 'approve-ai' })).status, 200);
    const first = await (await capture()).json();
    const replay = await (await capture()).json();
    assert.equal(replay.leads[0].id, first.leads[0].id);
    assert.equal(replay.leads[0].duplicate, true);
    const lead = await (await server.request('/api/leads/' + first.leads[0].id)).json();
    assert.equal(lead.lead.channel, 'whatsapp');
    assert.equal(lead.lead.message, '');
    assert.equal((await server.request('/api/whatsapp/threads/work-thread', 'POST', { action: 'exclude-chat' })).status, 200);
    assert.equal((await server.request('/api/leads/' + first.leads[0].id)).status, 404);
    assert.equal((await server.request('/api/people/' + lead.lead.contactId)).status, 404);
    // A contact with an ID copy stays, so the copy can still be opened and deleted.
    const filed = (await (await server.request('/api/leads/whatsapp', 'POST', { threadIds: ['filed-thread'] })).json()).leads[0];
    const { contactId } = (await (await server.request('/api/leads/' + filed.id)).json()).lead;
    const added = await server.request('/api/attachments/contact/' + contactId, 'POST', { purpose: 'fica', name: 'id.pdf', content: Buffer.from('%PDF-1.4 fictional').toString('base64') });
    assert.equal(added.status, 201);
    const file = '/api/attachments/' + (await added.json()).attachment.id;
    assert.equal((await server.request('/api/whatsapp/threads/filed-thread', 'POST', { action: 'exclude-chat' })).status, 200);
    assert.equal((await server.request('/api/leads/' + filed.id)).status, 404);
    assert.equal((await server.request('/api/people/' + contactId)).status, 200);
    assert.equal((await server.request(file)).status, 200);
    assert.equal((await server.request(file, 'DELETE')).status, 200);
  } finally { if (server) await server.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('team inbox handoff scopes conversations, notes and CRM links for two agents', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-inbox-agency-'));
  const fixture = await setupLeadAgency(directory);
  const { owner, agents: [first, second], outsider, teamId, api, workspaceId, env } = fixture;
  const id = 'team-chat';
  try {
    const person = await api('people', 'POST', { name: 'Fictional Inbox Buyer', phones: ['0821112233'] }, owner, 201);
    const enquiry = await api('leads', 'POST', { externalId: 'enquiry-inbox-fixture', contactId: person.id, type: 'Buyer' }, owner, 201);
    await fixture.server.stop(); fixture.server = null;
    const store = await openStore(join(directory, 'pilot', 'workspaces', workspaceId), { demo: false });
    const at = new Date().toISOString();
    await store.update(state => {
      state.whatsappThreads.push({ id, phoneId: 'fixture', sender: '27821112233', contact: 'Fictional Inbox Buyer', listingId: '', handoff: null,
        messages: [{ id: 'incoming-1', direction: 'incoming', text: 'Can I view the property?', at }] });
      (state.activity ??= []).push({ id: 'draft-activity', source: 'whatsapp', type: 'draft_prepared', contact: 'Fictional Inbox Buyer', recordId: id, createdAt: at });
    });
    fixture.server = await launch(directory, env);
    const inbox = (account, folder = 'new') => api('inbox?scope=team&folder=' + folder, 'GET', undefined, account);
    const detail = (account, code = 200) => api('inbox/' + id, 'GET', undefined, account, code);
    const action = (account, data, code = 200) => api('inbox/' + id, 'POST', data, account, code);
    assert.equal((await inbox(first)).items[0].unread, 1);
    await action(first, { action: 'read', incomingId: 'incoming-1' });
    assert.equal((await inbox(first)).unread, 0);
    assert.equal((await inbox(second)).unread, 1);

    await action(owner, { action: 'assign', teamId, ownerId: '' });
    await detail(outsider, 404);
    assert.deepEqual((await api('workspace', 'GET', undefined, outsider)).whatsappThreads, []);
    assert.deepEqual((await api('activity', 'GET', undefined, outsider)).items, []);
    const outsideCatchup = await api('catch-up', 'GET', undefined, outsider);
    assert.equal(outsideCatchup.latestMessageAt, null);
    assert.deepEqual(outsideCatchup.recent, []);
    assert.deepEqual(outsideCatchup.inbox, []);
    assert.equal((await api('activity?scope=whatsapp', 'GET', undefined, outsider)).total, 0);
    const teamCatchup = await api('catch-up?from=' + localDay() + '&to=' + localDay(), 'GET', undefined, first);
    assert.equal(teamCatchup.latestMessageAt, at);
    assert.equal(teamCatchup.inbox[0].id, id);
    assert.equal(teamCatchup.summary.find(row => row.type === 'draft_prepared').count, 1);
    assert.equal(teamCatchup.recent[0].recordId, id);
    const earlierCatchup = await api('catch-up?to=2000-01-01', 'GET', undefined, first);
    assert.deepEqual(earlierCatchup.recent, []);
    assert.equal(earlierCatchup.inbox[0].id, id);
    await api('catch-up?from=2026-02-30', 'GET', undefined, first, 400);
    await api('whatsapp/threads/' + id, 'POST', { action: 'take-over' }, outsider, 404);

    await action(owner, { action: 'link', contactId: person.id, leadId: enquiry.id });
    assert.equal((await api('leads/' + enquiry.id, 'GET', undefined, owner)).lead.inboxThreadId, id);
    assert.equal((await api('people/' + person.id, 'GET', undefined, first)).inboxThreads[0].id, id);
    const claims = await Promise.all([first, second].map(account =>
      fixture.server.request('/api/inbox/' + id, 'POST', { action: 'take' }, account.headers)));
    assert.deepEqual(claims.map(r => r.status).sort(), [200, 404]);
    const winner = claims[0].ok ? first : second;
    const teammate = winner === first ? second : first;
    assert.equal((await detail(winner)).ownerId, winner.id);
    assert.equal((await detail(winner)).contact.id, person.id);
    assert.equal((await detail(winner)).lead, null);
    const note = { action: 'mention', to: owner.id, text: 'Private fixture note', requestId: randomUUID() };
    await action(winner, note);
    await action(winner, note);
    assert.equal((await detail(owner)).notes.length, 1);
    assert.doesNotMatch(JSON.stringify(await api('workspace', 'GET', undefined, owner)), /Private fixture note/);
    const exported = await api('workspaces/' + workspaceId + '/export', 'GET', undefined, owner);
    assert.doesNotMatch(JSON.stringify(exported), /Private fixture note/);
    await action(winner, { action: 'mention', to: outsider.id, text: 'No access', requestId: randomUUID() }, 400);

    await action(winner, { action: 'assign', teamId, ownerId: teammate.id });
    await detail(winner, 404);
    assert.equal((await detail(teammate)).notes.length, 0);
    assert.equal((await inbox(teammate, 'assigned')).items[0].id, id);
    assert.equal((await inbox(teammate, 'open')).items[0].id, id);
    assert.equal((await inbox(outsider, 'open')).total, 0);
    assert.equal((await api('people/' + person.id, 'GET', undefined, winner)).inboxThreads.length, 0);
    await action(teammate, { action: 'close' });
    assert.ok((await inbox(teammate, 'closed')).items[0].closedAt);
    assert.equal((await inbox(teammate, 'open')).total, 0);
    const handled = await api('catch-up', 'GET', undefined, teammate);
    assert.deepEqual(handled.inbox, []);
    assert.equal(handled.summary.find(row => row.type === 'resolved').count, 1);
    await action(teammate, { action: 'reopen' });
    assert.deepEqual((await detail(teammate)).timeline.map(row => row.type), ['assigned', 'linked', 'taken', 'assigned', 'closed', 'reopened']);

    const ownerLead = (await api('leads/' + enquiry.id, 'GET', undefined, owner)).lead;
    assert.equal(ownerLead.ownerId, '');
    await api('whatsapp/threads/' + id, 'POST', { action: 'exclude-chat' }, teammate);
    await detail(owner, 404);
    assert.equal((await api('people/' + person.id, 'GET', undefined, owner)).inboxThreads.length, 0);
  } finally { if (fixture.server) await fixture.server.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('local handled chats leave catch-up without agency closedAt and return when reopened', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-local-catchup-'));
  let server;
  try {
    const store = await openStore(directory, { demo: false });
    await store.update(state => state.whatsappThreads.push({
      id: 'local-chat', contact: 'Fictional local contact', phoneId: 'fixture', sender: '27820000000',
      handoff: { status: 'owned' }, messages: [{ id: 'inbound', direction: 'incoming', at: new Date().toISOString() }]
    }));
    server = await launch(directory);
    const catchup = () => server.request('/api/catch-up').then(response => response.json());
    assert.equal((await catchup()).inbox[0].id, 'local-chat');
    assert.equal((await server.request('/api/whatsapp/threads/local-chat', 'POST', { action: 'resolve' })).status, 200);
    const handled = await catchup();
    assert.equal(handled.totals.inbox, 0);
    assert.deepEqual(handled.inbox, []);
    assert.equal(handled.summary.find(row => row.type === 'resolved').count, 1);
    await server.stop(); server = undefined;
    const persisted = await openStore(directory, { demo: false });
    await persisted.update(state => { state.whatsappThreads.find(row => row.id === 'local-chat').handoff.status = 'waiting'; });
    server = await launch(directory);
    assert.equal((await catchup()).inbox[0].id, 'local-chat');
  } finally { if (server) await server.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('WhatsApp recap drill-down retains visible-thread scope through pagination and CSV while default history stays mixed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-history-scope-'));
  let server;
  try {
    const store = await openStore(directory, { demo: false });
    const at = new Date().toISOString();
    await store.update(state => {
      state.whatsappThreads.push({ id: 'visible', contact: 'Fictional chat', messages: [] },
        { id: 'excluded', excluded: true, contact: 'Excluded chat', messages: [] });
      state.activity ??= [];
      for (let index = 0; index < 26; index++) state.activity.push({
        id: 'chat-event-' + index, type: 'draft_prepared', source: 'whatsapp', recordId: 'visible', createdAt: at
      });
      state.activity.push(
        { id: 'assistant-event', type: 'draft_prepared', source: 'assistant', recordId: 'conversation', createdAt: at },
        { id: 'deleted-event', type: 'draft_prepared', source: 'whatsapp', recordId: 'deleted-thread', createdAt: at },
        { id: 'excluded-event', type: 'draft_prepared', source: 'whatsapp', recordId: 'excluded', createdAt: at }
      );
    });
    server = await launch(directory);
    const get = path => server.request(path).then(response => response.json());
    const scope = '?type=draft_prepared&scope=whatsapp';
    const recap = await get('/api/catch-up');
    assert.equal(recap.summary.find(row => row.type === 'draft_prepared').count, 26);
    const first = await get('/api/activity' + scope);
    const second = await get('/api/activity' + scope + '&page=2');
    assert.equal(first.total, 26);
    assert.equal(first.items.length, 25);
    assert.equal(second.total, 26);
    assert.equal(second.items.length, 1);
    assert.ok([...first.items, ...second.items].every(row => row.source === 'whatsapp' && row.recordId === 'visible'));
    const csv = await (await server.request('/api/activity.csv' + scope)).text();
    assert.equal(csv.trim().split('\r\n').length, 27);
    assert.doesNotMatch(csv, /assistant|deleted-thread|excluded/);
    const mixed = await get('/api/activity?type=draft_prepared');
    assert.equal(mixed.total, 28, 'default history retains assistant and archived-thread activity');
    assert.equal((await server.request('/api/activity?scope=unknown')).status, 400);
  } finally { if (server) await server.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('inbox replies retain their agent and provider state, and new incoming reopens a handled chat', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-inbox-delivery-'));
  try {
    const store = await openStore(directory);
    const actor = { id: 'first-agent', agency: true, manage: false, members: [{ id: 'first-agent', name: 'First Agent', role: 'agent' }], teams: [] };
    const out = [];
    const whatsapp = createWhatsApp({ store, env: { ...whatsappEnv, WHATSAPP_AUTO_REPLY: '0' }, fetchMessage: async (url, options) => {
      out.push(JSON.parse(options.body).text.body);
      return Response.json({ messages: [{ id: 'provider-outbound-id' }] });
    } });
    const receive = (id, text) => whatsapp.receive(...signed(incoming(id, text)));
    await receive('agent-inbound-one', 'Can I view this house?');
    const threadId = store.snapshot().whatsappThreads[0].id;
    const get = () => {
      const state = store.snapshot();
      return inboxDetail(state, state.whatsappThreads[0], actor, true);
    };
    const change = action => store.update(state => applyInboxAction(state, state.whatsappThreads[0], actor, { action }));
    const authorize = thread => authorizeWhatsApp(thread, actor, 'reply');
    await change('take');
    const reply = { action: 'reply', requestId: randomUUID(), text: 'Yes, what time suits you?' };
    await whatsapp.action(threadId, reply, { agentId: actor.id, authorize });
    await whatsapp.action(threadId, reply, { agentId: actor.id, authorize });
    assert.deepEqual(out, [reply.text]);
    assert.equal(get().messages.at(-1).agentId, actor.id);
    assert.equal(get().messages.at(-1).delivery, 'accepted');
    assert.equal(get().messages.at(-1).providerId, 'provider-outbound-id');
    assert.equal(get().messages.at(-1).id, reply.requestId);
    const status = outcome => {
      const event = incoming('unused', 'unused');
      const value = event.entry[0].changes[0].value;
      value.messages = [];
      value.statuses = [{ id: 'provider-outbound-id', status: outcome }];
      return whatsapp.receive(...signed(event));
    };
    await status('delivered');
    await status('delivered');
    await status('failed');
    assert.equal(get().messages.at(-1).delivery, 'delivered');
    assert.equal(store.snapshot().activity.filter(row => row.type === 'reply_delivered').length, 1);
    await change('close');
    assert.ok(get().closedAt);
    // F4: the take, the reply, its delivery and the close all name the agent who did them.
    assert.deepEqual(store.snapshot().activity.filter(row => row.recordId === threadId).map(row => row.type + ':' + row.actorKind + ':' + (row.actorId ?? '')),
      ['handoff:sylon:', 'takeover:member:first-agent', 'reply_sent:member:first-agent', 'reply_delivered:member:first-agent', 'resolved:member:first-agent']);
    assert.equal(get().canReply, false);
    await receive('agent-inbound-one', 'Can I view this house?');
    assert.ok(get().closedAt);
    await receive('agent-inbound-two', 'Could I come tomorrow?');
    assert.equal(get().closedAt, null);
    assert.equal(get().ownerId, actor.id);
    assert.equal(get().timeline.at(-1).type, 'incoming-reopened');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('linked lead, tasks, agenda, pipeline and reporting stay consistent through a win', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-release-journey-'));
  const fixture = await setupLeadAgency(directory);
  const { owner, agents: [agent, other], api, workspaceId } = fixture;
  try {
    const date = localDay();
    const person = await api('people', 'POST', { name: 'Journey Fixture', tags: ['Spring'] }, owner, 201);
    const lead = await api('leads', 'POST', { externalId: 'release-lead', contactId: person.id, type: 'Buyer' }, owner, 201);
    await api('leads/' + lead.id, 'POST', { action: 'assign', ownerId: agent.id }, owner);
    const body = { title: 'Arrange a viewing', leadId: lead.id, due: date, repeat: 'Weekly', priority: 'Urgent' };
    const create = () => fixture.server.request('/api/tasks', 'POST', body, { ...agent.headers, 'Idempotency-Key': 'fixture-task-request-123' });
    const [first, duplicate] = await Promise.all([create(), create()]);
    assert.equal(first.status, 200);
    const task = await first.json();
    assert.deepEqual(await duplicate.json(), task);
    const tasks = await api('tasks', 'GET', undefined, agent);
    assert.equal(tasks.rows.length, 1);
    assert.equal(tasks.rows[0].contactId, person.id);
    await api('tasks/' + task.id, 'GET', undefined, other, 404);
    const due = await api('follow-up?due=due&tag=Spring', 'GET', undefined, agent);
    assert.equal(due.rows[0].id, person.id);
    const list = await api('follow-up', 'POST', { name: 'Spring follow-ups', shared: false, filters: { tag: 'Spring' } }, agent);
    await api('follow-up?list=' + list.id, 'GET', undefined, other, 404);
    await api('tasks/' + task.id, 'POST', { action: 'complete' }, agent);
    const recurring = await api('tasks', 'GET', undefined, agent);
    assert.equal(recurring.rows.length, 1);
    assert.ok(recurring.rows[0].due > date);
    await api('tasks/' + task.id, 'POST', { action: 'complete' }, agent, 409);
    assert.equal((await api('follow-up?due=due&tag=Spring', 'GET', undefined, agent)).count, 0);

    const deal = await api('deals', 'POST', { title: 'Journey sale', leadId: lead.id, stage: 'Offer',
      value: 323456789, commission: 1234567, expectedClose: date }, agent);
    await api('deals/' + deal.id, 'GET', undefined, other, 404);
    await api('pipelines/sales', 'PUT', { name: 'Sales', stages: ['Enquiry', 'Viewing'] }, owner, 409);
    const { emptyVersion } = await api('checklists', 'GET', undefined, owner);
    const checklist = { pipelineId: 'sales', stage: 'Offer', version: emptyVersion,
      items: [{ title: 'Review offer document', days: 0 }, { title: 'Check financing', days: 3, ownerId: other.id }] };
    await api('checklists', 'POST', checklist, owner);
    await api('checklists', 'POST', checklist, owner, 412);
    await api('deals/' + deal.id, 'POST', { action: 'checklist' }, agent);
    await api('deals/' + deal.id, 'POST', { action: 'checklist' }, agent, 409);
    let details = await api('deals/' + deal.id, 'GET', undefined, agent);
    const review = details.tasks.find(row => row.kind === 'Document review');
    assert.ok(review);
    assert.equal(details.reviews.find(row => row.id === review.id).ownerId, agent.id);
    assert.equal(details.reviews.find(row => row.ownerId === other.id).id, '');
    const assigned = (await api('tasks', 'GET', undefined, other)).rows.find(row => row.title === 'Check financing');
    const dueDate = new Date(date + 'T00:00:00Z');
    dueDate.setUTCDate(dueDate.getUTCDate() + 3);
    assert.equal(assigned.due, dueDate.toISOString().slice(0, 10));
    await api('tasks/' + review.id, 'POST', { action: 'complete', outcome: 'Approved' }, agent);

    const viewing = await api('calendar', 'POST', { title: 'Journey viewing', date, time: '10:30', duration: 30,
      kind: 'Viewing', status: 'Completed', dealId: deal.id, leadId: lead.id }, agent, 201);
    const appointment = viewing.calendar.find(row => row.title === 'Journey viewing');
    assert.equal(appointment.contactId, person.id);
    assert.equal((await fixture.server.request('/api/calendar/' + appointment.id + '.ics', 'GET', undefined, other.headers)).status, 404);
    details = await api('deals/' + deal.id, 'GET', undefined, agent);
    assert.equal(details.appointments[0].id, appointment.id);
    await api('leads/' + lead.id, 'POST', { action: 'worked' }, agent);
    await api('deals/' + deal.id, 'PUT', { outcome: 'Won', stage: 'Transfer' }, agent);
    const board = await api('deals?outcome=Won', 'GET', undefined, agent);
    assert.equal(board.rows[0].stage, 'Transfer');
    const reports = await api('reports?from=' + date + '&to=' + date, 'GET', undefined, owner);
    assert.deepEqual([reports.totals.leads, reports.totals.answered, reports.totals.won, reports.totals.viewings, reports.totals.commission], [1, 1, 1, 1, 1234567]);
    assert.equal(reports.sources[0].won, 1);
    assert.equal((await api('reports', 'GET', undefined, other)).totals.won, 0);
    const csv = await fixture.server.request('/api/reports.csv?from=' + date + '&to=' + date, 'GET', undefined, owner.headers);
    const reportCsv = await csv.text();
    assert.match(reportCsv, /"deal".*"Transfer".*"Won"/);
    assert.ok(reportCsv.includes('"first_response","' + lead.id + '"'));
    assert.ok(reportCsv.includes('"appointment","' + appointment.id + '"'));
    assert.equal((await fixture.server.request('/api/reports.csv', 'GET', undefined, other.headers)).status, 403);
    const contact = await api('people/' + person.id, 'GET', undefined, owner);
    assert.equal(contact.deals[0].id, deal.id);
    const activity = await api('activity?type=deal_won', 'GET', undefined, agent);
    assert.equal(activity.items[0].recordId, deal.id);
    assert.equal((await api('activity?type=deal_won', 'GET', undefined, other)).total, 0);
    await api('goals', 'POST', { metric: 'won', from: date, to: date, ownerId: agent.id, target: 3 }, owner);
    assert.equal((await api('reports', 'GET', undefined, agent)).goals[0].actual, 1);
    const responseGoal = await api('goals', 'POST', { metric: 'worked', from: date, to: date, ownerId: agent.id, target: 2 }, owner);
    await api('goals', 'POST', { metric: 'worked', from: date, to: date, ownerId: agent.id, target: 3 }, owner, 409);
    const query = 'reports?from=' + date + '&to=' + date + '&owner=' + agent.id;
    const viewings = await api(query + '&metric=viewings', 'GET', undefined, owner);
    assert.equal(viewings.qualifying[0].id, appointment.id);
    const linkedGoal = await api(query + '&goal=' + responseGoal.id, 'GET', undefined, owner);
    assert.equal(linkedGoal.goals.find(row => row.id === responseGoal.id).qualifying[0].id, lead.id);
    await api('reports?goal=' + responseGoal.id, 'GET', undefined, other, 404);
    await api('deals/' + deal.id, 'PUT', { ownerId: other.id }, owner);
    const attributed = await api(query + '&metric=won', 'GET', undefined, owner);
    assert.equal(attributed.totals.won, 1);
    assert.equal(attributed.qualifying[0].ownerId, agent.id);
    assert.equal((await api('reports?owner=' + other.id, 'GET', undefined, owner)).totals.won, 0);
    assert.equal((await api('reports?owner=' + agent.id, 'GET', undefined, agent)).totals.won, 0);
    await api('deals/' + deal.id, 'PUT', { outcome: 'Open' }, other);
    assert.equal((await api('reports?from=' + date + '&to=' + date, 'GET', undefined, owner)).totals.won, 0);
    await api('deals/' + deal.id, 'PUT', { outcome: 'Won' }, other);
    assert.equal((await api(query + '&metric=won', 'GET', undefined, owner)).qualifying.length, 0);
    const reassigned = await api('reports?owner=' + other.id + '&metric=won', 'GET', undefined, owner);
    assert.equal(reassigned.qualifying[0].id, deal.id);
    assert.equal(reassigned.qualifying[0].ownerId, other.id);
    assert.equal((await api('workspaces/' + workspaceId + '/export', 'GET', undefined, owner)).deals[0].id, deal.id);
  } finally { if (fixture.server) await fixture.server.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('reports separate enquiry dates from response dates and count a provider message once', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-report-period-'));
  try {
    const store = await openStore(directory, { demo: false });
    const original = 'original-agent';
    const reassigned = 'new-agent';
    const at = (day, time) => '2026-11-' + day + 'T' + time + ':00.000+02:00';
    await store.update(state => {
      state.leads.push(
        { id: 'early', name: 'Early enquiry', kind: 'enquiry', ownerId: reassigned, source: 'Agency website', receivedAt: at('11', '15:00') },
        { id: 'waiting', name: 'Waiting enquiry', kind: 'enquiry', ownerId: original, source: 'Agency website', receivedAt: at('12', '10:00') }
      );
      const human = { id: 'one-message', direction: 'agent', delivery: 'delivered', agentId: original, at: at('12', '09:12') };
      state.whatsappThreads.push({ id: 'early-thread', inbox: { leadId: 'early' }, messages: [
        { id: 'auto', direction: 'sylon', delivery: 'accepted', at: at('11', '15:01') },
        { id: 'failed', direction: 'agent', delivery: 'failed', agentId: reassigned, at: at('11', '15:05') },
        human, { ...human }, { id: 'reply', direction: 'incoming', at: at('12', '09:14') }
      ] });
    });
    const state = store.snapshot();
    const actor = { id: 'manager', manage: true, members: [], teams: [] };
    const filter = query => report(state, actor, new URLSearchParams(query), '2026-11-12');
    const current = filter('from=2026-11-12&to=2026-11-12&metric=worked&owner=' + original);
    assert.equal(current.totals.leads, 1);
    assert.equal(current.totals.answered, 0);
    assert.equal(current.totals.responses, 1);
    assert.deepEqual(current.qualifying.map(row => row.id), ['early']);
    const cohort = filter('from=2026-11-11&to=2026-11-11&owner=' + reassigned);
    assert.equal(cohort.totals.answered, 1);
    assert.equal(cohort.totals.automated, 1);
    assert.equal(cohort.totals.twoWay, 1);
    assert.equal(cohort.totals.responses, 0);
    assert.equal(cohort.leads[0].responseOwnerId, original);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('WhatsApp templates resolve against the authorised thread, and opted-out contacts cannot be replied to', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-release-template-'));
  let server;
  try {
    const state = await openStore(directory);
    await state.update(workspace => {
      workspace.contacts[0].blockedChannels = ['WhatsApp'];
      workspace.whatsappThreads.push({
        id: 'template-thread', phoneId: 'test', sender: '27821234567', contact: workspace.contacts[0].name,
        listingId: 'demo-1', messages: [], handoff: { status: 'owned' }, inbox: { contactId: workspace.contacts[0].id }
      });
    });
    server = await launch(directory);
    const template = await (await server.request('/api/templates', 'POST', { name: 'Viewing', text: 'Hello {{contact}}, can you view {{listing}}?' })).json();
    const preview = await (await server.request('/api/templates/preview', 'POST', { templateId: template.id, threadId: 'template-thread' })).json();
    assert.match(preview.text, /Amara Jacobs.*18 Kloof Street/);
    assert.deepEqual(preview.missing, []);
    const detail = await (await server.request('/api/inbox/template-thread')).json();
    assert.match(detail.replyStatus, /opted out/);
    assert.equal((await server.request('/api/inbox/template-thread', 'POST', { action: 'reply', text: 'Hello', requestId: randomUUID() })).status, 409);
    assert.equal((await server.request('/api/templates/preview', 'POST', { templateId: template.id, threadId: 'missing' })).status, 404);
  } finally { if (server) await server.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('workflow preview, versioning and delayed runs keep state through restart and stop on reply', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-workflow-'));
  const fixture = await setupLeadAgency(directory);
  const { owner, agents: [agent, other], api, workspaceId, env } = fixture;
  const config = { name: 'Fictional viewing follow-up', trigger: 'manual', stopOnReply: true, conditions: {},
    steps: [{ kind: 'task', text: 'Confirm a viewing', delay: 0 }, { kind: 'note', text: 'Original version note', delay: 10 }] };
  try {
    const person = await api('people', 'POST', { name: 'Workflow Buyer', emails: ['buyer@example.test'] }, owner, 201);
    const enquiry = await api('leads', 'POST', { externalId: 'workflow-fixture-lead', contactId: person.id, type: 'Buyer' }, owner, 201);
    await api('leads/' + enquiry.id, 'POST', { action: 'assign', ownerId: agent.id }, owner);
    const preview = await api('workflows', 'POST', { action: 'preview', config, contactId: person.id }, owner);
    assert.deepEqual(preview.steps.map(row => [row.status, row.afterMinutes]), [['ready', 0], ['ready', 10]]);
    assert.equal((await api('tasks', 'GET', undefined, owner)).rows.length, 0);
    const rule = await api('workflows', 'POST', { action: 'publish', config }, owner);
    await api('workflows', 'GET', undefined, agent, 403);
    const start = { action: 'start', id: rule.id, leadId: enquiry.id, requestId: randomUUID() };
    const run = await api('workflow-runs', 'POST', start, owner);
    assert.equal((await api('workflow-runs', 'POST', start, owner)).id, run.id);
    assert.equal((await api('tasks', 'GET', undefined, owner)).rows.length, 1);
    assert.equal((await api('workflow-runs?contact=' + person.id, 'GET', undefined, agent)).rows[0].status, 'pending');
    assert.equal((await api('workflow-runs', 'GET', undefined, other)).rows.length, 0);
    await api('workflows', 'POST', { action: 'publish', id: rule.id, revision: 1, config: { ...config,
      steps: [{ kind: 'note', text: 'New version only', delay: 0 }] } }, owner);
    await api('workflow-runs', 'POST', { action: 'pause', id: run.id }, owner);
    await fixture.server.stop(); fixture.server = null;

    const store = await openStore(join(directory, 'pilot', 'workspaces', workspaceId), { demo: false });
    await store.update(state => {
      const current = state.workflowRuns.find(row => row.id === run.id);
      current.dueAt = new Date(Date.now() - 10).toISOString();
    });
    fixture.server = await launch(directory, env);
    assert.equal((await api('workflow-runs', 'GET', undefined, owner)).rows[0].status, 'paused');
    await api('workflow-runs', 'POST', { action: 'resume', id: run.id }, owner);
    const history = (await api('workflow-runs', 'GET', undefined, owner)).rows[0];
    assert.equal(history.version, 1);
    assert.equal(history.status, 'completed');
    assert.equal(history.history.at(-1).text, 'Original version note');

    const delayed = await api('workflows', 'POST', { action: 'publish', config: { ...config,
      steps: [{ kind: 'task', text: 'Must stop on reply', delay: 15 }] } }, owner);
    const stopped = await api('workflow-runs', 'POST', { ...start, id: delayed.id, requestId: randomUUID() }, owner);
    await fixture.server.stop(); fixture.server = null;
    const reload = await openStore(join(directory, 'pilot', 'workspaces', workspaceId), { demo: false });
    await reload.update(state => {
      const current = state.workflowRuns.find(row => row.id === stopped.id);
      current.replySince = new Date(Date.now() - 60000).toISOString();
      current.dueAt = new Date(Date.now() - 10).toISOString();
      state.whatsappThreads.push({ id: 'reply-fixture', contact: 'Workflow Buyer', messages: [{ direction: 'incoming', id: 'received',
        at: new Date().toISOString(), text: 'I already replied.' }], inbox: { leadId: enquiry.id, contactId: person.id } });
    });
    fixture.server = await launch(directory, env);
    const row = (await api('workflow-runs', 'GET', undefined, owner)).rows.find(row => row.id === stopped.id);
    assert.equal(row.status, 'stopped');
    assert.equal(row.history.at(-1).reason, 'The contact replied');
    assert.equal((await api('tasks', 'GET', undefined, owner)).rows.length, 1);
  } finally { if (fixture.server) await fixture.server.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('workflow drafts stay review-only and deal PDFs stay within deal permissions', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-doc-workflow-'));
  const fixture = await setupLeadAgency(directory);
  const { owner, agents: [agent, other], api, workspaceId } = fixture;
  try {
    const person = await api('people', 'POST', { name: 'Document Buyer', emails: ['document@example.test'], ownerId: agent.id }, owner, 201);
    const contactRecap = await api('contact-recap?contact=' + person.id, 'GET', undefined, agent);
    assert.equal(contactRecap.contact, 'Document Buyer');
    const rule = await api('workflows', 'POST', { action: 'publish', config: { name: 'Review-only draft', trigger: 'manual', conditions: {},
      steps: [{ kind: 'draft', channel: 'Email', text: 'Hi {{contact}}, we have an update.' }] } }, owner);
    const run = await api('workflow-runs', 'POST', { action: 'start', id: rule.id, contactId: person.id, requestId: randomUUID() }, owner);
    const output = (await api('workflow-runs?contact=' + person.id, 'GET', undefined, agent)).rows.find(row => row.id === run.id);
    const draft = output.history[0];
    assert.equal(draft.status, 'draft');
    assert.equal(draft.text, 'Hi Document Buyer, we have an update.');
    assert.equal((await api('work-alerts', 'GET', undefined, agent)).rows[0].recordId, run.id);
    await api('workflow-runs', 'POST', { action: 'review-draft', id: run.id, draftId: draft.id, text: 'Not for this agent' }, other, 404);
    await api('workflow-runs', 'POST', { action: 'review-draft', id: run.id, draftId: draft.id, text: 'Reviewed copy' }, agent);
    assert.equal((await api('work-alerts', 'GET', undefined, agent)).rows.length, 0);
    assert.equal((await api('workflow-runs', 'GET', undefined, agent)).rows[0].history[0].review, 'saved');

    const deal = await api('deals', 'POST', { title: 'Protected deal', contactId: person.id }, agent);
    const file = Buffer.from('%PDF-1.4\nFictional PDF fixture\n%%EOF\n');
    const url = 'deals/' + deal.id + '/documents';
    await api(url, 'POST', { name: 'not-a-pdf.pdf', content: Buffer.from('plain').toString('base64') }, agent, 400);
    await api(url, 'POST', { name: '../fixture.pdf', content: file.toString('base64') }, agent, 400);
    await api(url, 'POST', { name: 'fixture.pdf', content: file.toString('base64') }, other, 404);
    const saved = await api(url, 'POST', { name: 'fixture.pdf', content: file.toString('base64') }, agent, 201);
    const fileUrl = '/api/' + url + '/' + saved.document.id;
    assert.equal((await fixture.server.request(fileUrl, 'GET', undefined, other.headers)).status, 404);
    const downloaded = await fixture.server.request(fileUrl, 'GET', undefined, agent.headers);
    assert.match(downloaded.headers.get('content-disposition'), /^attachment;/);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), file);
    const registry = await readStored(join(directory, 'pilot', 'workspaces', workspaceId), 'workspace');
    assert.deepEqual(registry.documentAudit.map(row => row.action), ['uploaded', 'downloaded']);
    const dealView = await api('deals/' + deal.id, 'GET', undefined, owner);
    assert.equal(dealView.documents[0].name, 'fixture.pdf');
    assert.deepEqual(dealView.documentActivity.map(row => row.action), ['downloaded', 'uploaded']);
    assert.deepEqual((await api('deals/' + deal.id, 'GET', undefined, agent)).documentActivity, []);
    const otherFile = await api(url, 'POST', { name: 'second-fixture.pdf', content: file.toString('base64') }, agent, 201);
    const preservedEdit = await fixture.server.request('/api/deals/' + deal.id, 'PUT', { notes: 'Updated after upload' },
      { ...owner.headers, 'If-Match': '"' + dealView.row.version + '"' });
    assert.equal(preservedEdit.status, 200);
    assert.equal((await api('deals/' + deal.id, 'GET', undefined, owner)).documents.length, 2);
    const review = await api('tasks', 'POST', { title: 'Review the fixture', kind: 'Document review', dealId: deal.id,
      documentId: saved.document.id, due: localDay(), ownerId: other.id }, owner);
    const task = await api('tasks/' + review.id, 'GET', undefined, other);
    assert.deepEqual(task.documents.map(row => row.id), [saved.document.id]);
    await api('tasks/' + review.id, 'PUT', { documentId: otherFile.document.id }, other, 400);
    assert.equal((await fixture.server.request('/api/' + url + '/' + otherFile.document.id, 'GET', undefined, other.headers)).status, 404);
    assert.equal((await fixture.server.request(fileUrl, 'GET', undefined, other.headers)).status, 200);
    await api('tasks/' + review.id, 'PUT', { ownerId: fixture.outsider.id }, owner);
    assert.equal((await fixture.server.request(fileUrl, 'GET', undefined, other.headers)).status, 404);
    assert.equal((await fixture.server.request(fileUrl, 'GET', undefined, fixture.outsider.headers)).status, 200);
    await api('tasks/' + review.id, 'POST', { action: 'complete', outcome: 'Changes requested', reviewNote: 'Use the revised figure.' }, fixture.outsider);
    assert.equal((await fixture.server.request(fileUrl, 'GET', undefined, fixture.outsider.headers)).status, 404);
    const summary = (await api('deals/' + deal.id, 'GET', undefined, agent)).reviews[0];
    assert.equal(summary.outcome, 'Changes requested');
    assert.equal(summary.id, '');
    assert.equal(summary.note, undefined);
    assert.equal((await api('deals/' + deal.id, 'GET', undefined, owner)).reviews[0].note, 'Use the revised figure.');
  } finally { if (fixture.server) await fixture.server.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('lead-arrival workflow creates one task and pinned lists and lead priorities are scoped', { timeout: 14000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-release-followup-'));
  const fixture = await setupLeadAgency(directory);
  const { owner, agents: [agent, other], api, workspaceId, env } = fixture;
  try {
    await api('leads/settings', 'POST', { action: 'save-source', id: 'manual', label: 'Manual enquiry',
      fallback: { mode: 'agent', agentId: agent.id } }, owner);
    await api('workflows', 'POST', { action: 'publish', config: { name: 'New enquiries', trigger: 'lead-arrived',
      conditions: { stage: 'New' }, steps: [{ kind: 'task', text: 'Call the new lead' }] } }, owner);
    const data = { externalId: 'arrived-once', name: 'Priority Buyer', type: 'Buyer' };
    const lead = await api('leads', 'POST', data, owner, 201);
    assert.equal((await api('leads', 'POST', data, owner)).id, lead.id);
    await api('follow-up/new', 'POST', { action: 'pin' }, agent);
    assert.deepEqual((await api('follow-up', 'GET', undefined, agent)).pinned, ['new']);
    assert.deepEqual((await api('follow-up', 'GET', undefined, other)).pinned, []);
    await api('recommendations/' + lead.id, 'POST', { action: 'prioritise' }, agent);
    assert.equal((await api('recommendations', 'GET', undefined, agent)).rows[0].manual, true);
    await api('recommendations/' + lead.id, 'POST', { action: 'dismiss' }, agent);
    assert.equal((await api('recommendations', 'GET', undefined, agent)).rows.length, 0);
    assert.equal((await api('recommendations', 'GET', undefined, owner)).rows.length, 1);
    await fixture.server.stop(); fixture.server = null;
    const backup = await mkdtemp(join(tmpdir(), 'sylon-release-copy-'));
    try {
      await cp(directory, backup, { recursive: true });
      fixture.server = await launch(backup, env);
      const tasks = await api('tasks', 'GET', undefined, agent);
      assert.equal(tasks.rows.filter(row => row.title === 'Call the new lead').length, 1);
      assert.equal((await api('workflow-runs?lead=' + lead.id, 'GET', undefined, owner)).rows.length, 1);
      const store = await readStored(join(backup, 'pilot', 'workspaces', workspaceId), 'workspace');
      assert.equal(store.workflowEvents.length, 0);
      await fixture.server.stop(); fixture.server = null;
    } finally { await rm(backup, { recursive: true, force: true }); }
  } finally { if (fixture.server) await fixture.server.stop(); await rm(directory, { recursive: true, force: true }); }
});
