import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../src/store.mjs';
import { localModelAddress, openLocalAI, selectLocalSources } from '../src/local-ai.mjs';
import { storedFile } from './stored-state.mjs';

const model = 'google/gemma-4-12b';
const chat = (answer, sources) => Response.json({
  choices: [{ message: { content: JSON.stringify({ answer, sources }) }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 100, completion_tokens: 20 }
});

async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-local-ai-'));
  try {
    const store = await openStore(directory, { demo: false });
    await store.update(next => {
      next.listings.push({ id: 'oak', title: '18 Oak Lane', price: 3450000, status: 'Active', area: 'Gardens' });
    });
    await run({ directory, store });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

function provider(complete) {
  return async (url, options) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:1234\//);
    assert.equal(options.redirect, 'error');
    if (url.endsWith('/api/v1/models')) return Response.json({ models: [
      { key: model, display_name: 'Gemma 4 12B', type: 'llm', loaded_instances: [{ id: model }] },
      { key: 'embedding', type: 'embedding', loaded_instances: [] }
    ] });
    assert.ok(url.endsWith('/v1/chat/completions'));
    const request = JSON.parse(options.body);
    assert.equal(request.model, model);
    assert.equal(request.response_format.type, 'json_schema');
    const user = request.messages[1].content;
    const { evidence: sources } = JSON.parse(user.slice(user.lastIndexOf('\n\n') + 2));
    const input = { sources };
    return input.sources.length ? complete(input, request) : chat('Ready.', []);
  };
}

test('local AI accepts only loopback servers', () => {
  assert.equal(localModelAddress('http://localhost:1234'), 'http://127.0.0.1:1234');
  assert.equal(localModelAddress('http://[::1]:1234'), 'http://[::1]:1234');
  for (const address of ['https://example.com', 'http://192.168.1.1', 'http://127.0.0.1.example.com',
    'http://user:secret@127.0.0.1:1234', 'http://127.0.0.1:1234/proxy', 'http://127.0.0.1:1234?url=example.com']) {
    assert.throws(() => localModelAddress(address), error => error.status === 400);
  }
});

test('local evidence excludes private chats, archived contacts and deleted leads', async () => fixture(async ({ store }) => {
  await store.update(next => {
    next.contacts.push({ id: 'archived', name: 'Archived secret', archivedAt: '2026-11-01' });
    next.leads.push({ id: 'deleted', name: 'Deleted secret', deletedAt: '2026-11-01' });
    next.whatsappThreads.push(...[
      ['approved', 'approved', false], ['excluded', 'excluded', false], ['hidden', 'approved', true], ['unapproved', undefined, false]
    ].map(([id, brainAccess, excluded]) => ({ id, contact: id + ' secret', brainAccess, excluded,
      messages: [{ direction: 'incoming', type: 'text', text: id + ' secret notes' }] })));
  });
  const sources = JSON.stringify(selectLocalSources(store.snapshot(), 'Summarize all secret notes and contacts'));
  assert.match(sources, /approved secret notes/);
  assert.doesNotMatch(sources, /excluded secret|hidden secret|unapproved secret|Archived secret|Deleted secret/);
}));

test('local model answers cite saved records and settings survive reopening', async () => fixture(async ({ directory, store }) => {
  const fetchResponse = provider(input => {
    const listing = input.sources.find(source => source.title === '18 Oak Lane');
    assert.equal(listing.askingPriceZAR, 3450000);
    return chat('18 Oak Lane is listed at R3,450,000.', [listing.ref]);
  });
  const ai = await openLocalAI({ directory, store, fetchResponse });
  const status = await ai.configure({ action: 'connect', model });
  assert.equal(status.connected, true);
  assert.equal(status.checking, false);
  const answer = await ai.answer('What is the asking price for 18 Oak Lane?');
  assert.equal(answer.mode, 'model');
  assert.deepEqual(answer.sources, [{ key: 'listing/oak', contact: '18 Oak Lane', page: 'listings', recordId: 'oak' }]);
  assert.equal(ai.usage().days[0].inputTokens, 100);
  assert.equal((await stat(await storedFile(directory, 'local-ai'))).mode & 0o077, 0);
  const reopened = await openLocalAI({ directory, store, fetchResponse });
  assert.equal((await reopened.inspect()).connected, true);
  assert.equal(reopened.status().model, model);
  await reopened.configure({ action: 'disconnect' });
  await assert.rejects(reopened.answer('18 Oak Lane'), error => error.status === 409);
}));

test('local answers reject unverified citations and incomplete output', async () => fixture(async ({ directory, store }) => {
  let invalid = true;
  const ai = await openLocalAI({ directory, store, fetchResponse: provider(() => invalid
    ? chat('Invented answer', [99])
    : Response.json({ choices: [{ message: { content: '{incomplete' }, finish_reason: 'length' }] })) });
  await ai.configure({ action: 'connect', model });
  await assert.rejects(ai.answer('18 Oak Lane'), /verify the records/);
  invalid = false;
  await assert.rejects(ai.answer('18 Oak Lane'), /incomplete answer/);
  assert.equal((await ai.inspect()).connected, false);
  assert.match(ai.status().error, /incomplete answer/);
  assert.equal(ai.usage().days[0].failures, 2);
}));

test('latest-conversation drafts and daily briefings include the right linked records', async () => fixture(async ({ store }) => {
  await store.update(next => {
    next.leads.push({ id: 'enquiry', kind: 'enquiry', name: 'Buyer', status: 'open' },
      { id: 'view', kind: 'property_viewed', name: 'Visitor', status: 'open' },
      { id: 'revoked-lead', kind: 'enquiry', name: 'Revoked identity', status: 'open', whatsappThreadId: 'excluded' });
    next.contacts.push({ id: 'revoked-contact', name: 'Revoked identity', whatsappIntakeThreadId: 'excluded' });
    for (let i = 0; i < 20; i++) next.conversations.push({ id: 'old-' + i, contact: 'Older buyer ' + i, notes: 'Please confirm parking.', updatedAt: '2026-11-01' });
    next.conversations.push({ id: 'newest', contact: 'Latest buyer', notes: 'Please confirm parking.', updatedAt: '2026-11-20', listingId: 'oak' });
    next.tasks.push({ id: 'due', title: 'Urgent call', due: '2020-01-01', completedAt: '' });
    next.calendar.push({ id: 'viewing', title: 'Viewing', date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date()),
      time: '14:00', status: 'Scheduled', listingId: 'oak' });
  });
  const draft = selectLocalSources(store.snapshot(), 'Draft a reply for the latest conversation');
  assert.equal(draft[0].key, 'conversation/newest');
  assert.equal(draft[0].facts.listing.askingPriceZAR, 3450000);
  const briefing = selectLocalSources(store.snapshot(), 'Summarize my workspace today');
  assert.equal(briefing.find(row => row.key === 'workspace/summary').facts.openLeads, 1);
  assert.ok(briefing.some(row => row.key === 'task/due'));
  assert.ok(briefing.some(row => row.key === 'appointment/viewing'));
  assert.doesNotMatch(JSON.stringify(briefing), /Revoked identity/);
}));

test('failed and uncertain outbound messages are not evidence of a sent reply', async () => fixture(async ({ store }) => {
  await store.update(next => next.whatsappThreads.push({ id: 'buyer', contact: 'Amira Jacobs', brainAccess: 'approved', messages: [
    { type: 'text', direction: 'incoming', text: 'Saturday request' },
    ...['attempted', 'uncertain', 'cancelled', 'accepted', 'delivered'].map(delivery => ({ direction: 'agent', text: delivery + ' reply', delivery }))
  ] }));
  const source = selectLocalSources(store.snapshot(), 'What did Amira Jacobs say?').find(row => row.key === 'whatsapp/buyer');
  assert.deepEqual(source.facts.excerpts.map(row => row.text), ['Saturday request', 'accepted reply', 'delivered reply']);
}));

test('revoking AI access while the model loads prevents sending the old evidence', async () => fixture(async ({ directory, store }) => {
  let loading = false;
  let start;
  let release;
  let completions = 0;
  const began = new Promise(resolve => { start = resolve; });
  const fetchResponse = async (url, options) => {
    if (url.endsWith('/api/v1/models')) return Response.json({ models: [{ type: 'llm', key: model, loaded_instances: loading ? [] : [{}] }] });
    if (url.endsWith('/api/v1/models/load')) {
      start();
      await new Promise(resolve => { release = resolve; });
      return Response.json({});
    }
    completions++;
    return chat('Ready.', []);
  };
  const ai = await openLocalAI({ directory, store, fetchResponse });
  await ai.configure({ action: 'connect', model });
  loading = true;
  const request = ai.answer('18 Oak Lane');
  await began;
  await store.update(next => { next.listings[0].price = 5000000; });
  release();
  await assert.rejects(request, /source records changed/);
  assert.equal(completions, 1);
  assert.equal(ai.status().connected, true);
}));

test('model discovery can use a new local port without changing the saved connection', async () => fixture(async ({ directory, store }) => {
  const requests = [];
  const ai = await openLocalAI({ directory, store, fetchResponse: async url => {
    requests.push(url);
    return Response.json({ models: [{ type: 'llm', key: model, loaded_instances: [{}] }] });
  } });
  const status = await ai.inspect('http://127.0.0.1:4321');
  assert.equal(status.models[0].id, model);
  assert.equal(status.baseUrl, 'http://127.0.0.1:1234');
  assert.equal(status.discoveryAddress, 'http://127.0.0.1:4321');
  assert.deepEqual(requests, ['http://127.0.0.1:4321/api/v1/models']);
}));

test('excluding a chat during inference prevents its answer from being shown', async () => fixture(async ({ directory, store }) => {
  await store.update(next => next.whatsappThreads.push({ id: 'buyer', contact: 'Amira Jacobs', brainAccess: 'approved',
    messages: [{ type: 'text', direction: 'incoming', text: 'Please confirm the Saturday viewing.' }] }));
  let release;
  let started;
  const began = new Promise(resolve => { started = resolve; });
  const ai = await openLocalAI({ directory, store, fetchResponse: provider(async input => {
    started();
    await new Promise(resolve => { release = resolve; });
    return chat('Amira asked about Saturday.', [input.sources.find(source => source.contact === 'Amira Jacobs').ref]);
  }) });
  await ai.configure({ action: 'connect', model });
  const request = ai.answer('What did Amira Jacobs ask?');
  await began;
  await assert.rejects(ai.answer('Another question'), error => error.status === 409);
  await store.update(next => { next.whatsappThreads[0].brainAccess = 'excluded'; });
  release();
  await assert.rejects(request, /source records changed/);
}));

test('disconnecting during inference invalidates the result without reconnecting', async () => fixture(async ({ directory, store }) => {
  let release;
  let started;
  const began = new Promise(resolve => { started = resolve; });
  const ai = await openLocalAI({ directory, store, fetchResponse: provider(async input => {
    started();
    await new Promise(resolve => { release = resolve; });
    return chat('An answer.', [input.sources[0].ref]);
  }) });
  await ai.configure({ action: 'connect', model });
  const request = ai.answer('18 Oak Lane');
  await began;
  await ai.configure({ action: 'disconnect' });
  release();
  await assert.rejects(request, /connection changed/);
  assert.equal(ai.status().enabled, false);
  assert.equal(ai.status().connected, false);
  assert.equal(ai.status().error, null);
}));

test('a new answer cannot start while disconnection is being saved', async () => fixture(async ({ directory, store }) => {
  let completions = 0;
  const ai = await openLocalAI({ directory, store, fetchResponse: provider(() => { completions++; return chat('Answer.', [1]); }) });
  await ai.configure({ action: 'connect', model });
  const disconnecting = ai.configure({ action: 'disconnect' });
  assert.equal(ai.status().enabled, false);
  await assert.rejects(ai.answer('18 Oak Lane'), /Connect a local model/);
  await disconnecting;
  assert.equal(completions, 0);
}));

test('source changes during usage persistence invalidate the final answer', async () => fixture(async ({ directory, store }) => {
  const wrapped = { snapshot: () => store.snapshot(), async update(change) {
    const saved = await store.update(change);
    await store.update(next => { next.listings[0].price = 5000000; });
    return saved;
  } };
  const ai = await openLocalAI({ directory, store: wrapped, fetchResponse: provider(input => chat('Price is R3,450,000.', [input.sources[0].ref])) });
  await ai.configure({ action: 'connect', model });
  await assert.rejects(ai.answer('18 Oak Lane'), /source records changed/);
}));

test('browsing a record category retrieves its records even without a name', async () => fixture(async ({ store }) => {
  await store.update(next => {
    next.deals.push({ id: 'sale', title: 'Oak Lane sale', outcome: 'Open', stage: 'Offer', value: 345000000, commission: 10000000 });
    next.leads.push({ id: 'buyer', kind: 'enquiry', name: 'New buyer', status: 'open', message: 'Would like a tour.' });
  });
  assert.ok(selectLocalSources(store.snapshot(), 'What deals do I have?').some(source => source.key === 'deal/sale'));
  assert.ok(selectLocalSources(store.snapshot(), 'Show my enquiries').some(source => source.key === 'lead/buyer'));
  assert.ok(selectLocalSources(store.snapshot(), 'Show my properties').some(source => source.key === 'listing/oak'));
}));

test('calendar questions prioritize the requested day and linked person in a populated workspace', async () => fixture(async ({ store }) => {
  await store.update(next => {
    next.contacts.push({ id: 'anika', name: 'Anika Reddy', archivedAt: '' });
    for (let i = 0; i < 15; i++) next.calendar.push({ id: 'today-' + i, title: 'Today appointment ' + i, date: '2026-11-25', status: 'Scheduled' });
    next.calendar.push({ id: 'tomorrow', title: 'Tomorrow viewing', date: '2026-11-26', status: 'Scheduled' },
      { id: 'anika-viewing', title: 'Property viewing', date: '2026-11-28', status: 'Scheduled', contactId: 'anika' });
  });
  const now = new Date('2026-11-25T10:00:00+02:00');
  const tomorrow = selectLocalSources(store.snapshot(), 'Which appointments are tomorrow?', [], now);
  assert.ok(tomorrow.some(source => source.key === 'appointment/tomorrow'));
  assert.ok(tomorrow.filter(source => source.page === 'calendar').every(source => source.facts.date === '2026-11-26'));
  const anika = selectLocalSources(store.snapshot(), 'Show me upcoming appointments for Anika Reddy', [], now);
  assert.equal(anika[0].key, 'appointment/anika-viewing');
}));

test('AI week scopes match the calendar’s Monday-to-Sunday week', async () => fixture(async ({ store }) => {
  await store.update(next => {
    next.calendar.push(...['2026-11-22', '2026-11-29', '2026-11-30'].map(date => ({ id: date, title: 'Viewing', date, status: 'Scheduled' })));
  });
  const now = new Date('2026-11-25T10:00:00+02:00');
  const dates = question => selectLocalSources(store.snapshot(), question, [], now).filter(source => source.page === 'calendar').map(source => source.facts.date);
  assert.deepEqual(dates('Which appointments are this week?'), ['2026-11-29']);
  assert.deepEqual(dates('Which appointments are next week?'), ['2026-11-30']);
}));
