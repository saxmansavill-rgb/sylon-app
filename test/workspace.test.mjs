import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { createWhatsApp } from '../src/whatsapp.mjs';
import { openStore } from '../src/store.mjs';
import { once } from 'node:events';
import { mkdtemp, rm, readFile, mkdir, readdir, writeFile } from 'node:fs/promises';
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
    const saved = (await logged.json()).conversations[0];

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
    await mkdir(join(directory, 'workspace.tmp'));
    assert.equal((await server.request(path, 'PUT', { ...coreListing, description: 'Must not persist', photo })).status, 500);
    await rm(join(directory, 'workspace.tmp'), { recursive: true });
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

test('signed WhatsApp events create one persistent handoff and retire manual task creation', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-webhooks-'));
  let server;
  try {
    const legacy = { listings: [], conversations: [], tasks: [{ id: 'legacy-task', title: 'Previously saved task' }] };
    await writeFile(join(directory, 'workspace.json'), JSON.stringify(legacy));
    server = await launch(directory, { ...whatsappEnv, WHATSAPP_AUTO_REPLY: '0', WHATSAPP_ACCESS_TOKEN: '' });
    const initial = await (await server.request('/api/workspace')).json();
    assert.deepEqual(initial.whatsappThreads, []);
    assert.equal(initial.tasks, undefined);
    assert.equal((await server.request('/api/tasks', 'POST', {})).status, 404);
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
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'workspace.json'), 'utf8')).tasks, legacy.tasks);
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('Sylon replies only to supported questions and leaves paused chats with the agent', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-triage-'));
  try {
    const store = await openStore(directory);
    const sent = [];
    const integration = createWhatsApp({ store, env: whatsappEnv, fetchMessage: async (url, options) => {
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
    assert.equal(sent.length, 1);
    assert.match(sent[0].text.body, /18 Kloof Street/);
    assert.equal(thread().handoff, null);

    await receive('2', 'What is the price and can you send the lease agreement?');
    assert.equal(sent.length, 1);
    assert.equal(thread().handoff.title, 'Review lease request');
    await receive('3', 'Where is the property?');
    assert.equal(thread().handoff.messageId, '2');
    await integration.action(thread().id, { action: 'take-over' });
    await receive('4', 'Hello');
    assert.equal(sent.length, 1);
    const reply = { action: 'reply', text: 'I’ll review the lease and get back to you.', requestId: randomUUID() };
    await integration.action(thread().id, reply);
    await integration.action(thread().id, reply);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].text.body, reply.text);
    assert.equal(thread().messages.at(-1).delivery, 'accepted');

    await integration.action(thread().id, { action: 'resolve' });
    await receive('5', 'Hello');
    assert.equal(sent.length, 2);
    assert.equal(thread().handoff.status, 'waiting');
    await integration.action(thread().id, { action: 'take-over' });
    await integration.action(thread().id, { action: 'resolve' });
    await integration.action(thread().id, { action: 'resume' });
    await receive('6', 'Where is the property?');
    assert.equal(sent.length, 3);
    assert.equal(thread().handoff, null);
    assert.match(sent[2].text.body, /Gardens/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
