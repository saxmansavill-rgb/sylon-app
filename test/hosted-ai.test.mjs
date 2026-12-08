import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../src/store.mjs';
import { HttpError } from '../src/listing-details.mjs';
import { HOSTED_AI_MODEL, openHostedAI } from '../src/hosted-ai.mjs';
import { readStoredText } from './stored-state.mjs';

const testKey = 'sk-test-only-abcdefghijklmnopqrstuvwxyz0123456789';
const env = { SYLON_SECRET_KEY: 'test-only-master-key-with-at-least-32-characters' };
const verifyScope = () => {};
const response = (answer = 'Ready.', sources = [], usage = { input_tokens: 100, output_tokens: 25 }) => Response.json({
  status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ answer, sources }) }] }], usage
});
const provider = operation => async (url, options) => {
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.Authorization, 'Bearer ' + testKey);
  const request = JSON.parse(options.body);
  assert.equal(request.model, HOSTED_AI_MODEL);
  assert.equal(request.store, false);
  assert.equal(request.service_tier, 'default');
  assert.deepEqual(request.reasoning, { effort: 'none' });
  assert.equal(request.text.format.type, 'json_schema');
  assert.ok(request.max_output_tokens <= 1200);
  assert.equal(request.tools, undefined);
  assert.ok(!options.body.includes(testKey));
  const input = JSON.parse(request.input);
  return input.evidence.length ? operation(input, request, options) : response();
};

async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-hosted-ai-'));
  try {
    const store = await openStore(directory, { demo: false });
    await store.update(state => { state.listings.push({ id: 'oak', title: '18 Oak Lane', price: 3450000, area: 'Gardens', status: 'Active' }); });
    const callbacks = { snapshot: () => store.snapshot(), verifyScope };
    await run({ directory, store, callbacks });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('hosted AI tests a key before saving it encrypted and returns cited CRM answers', async () => fixture(async ({ directory, store, callbacks }) => {
  const fetchResponse = provider(({ evidence }) => {
    const listing = evidence.find(row => row.title === '18 Oak Lane');
    assert.equal(listing.askingPriceZAR, 3450000);
    return response('18 Oak Lane is listed at R3,450,000.', [listing.ref]);
  });
  const ai = await openHostedAI({ directory, store, env, fetchResponse });
  assert.equal(ai.status().enabled, false);
  await ai.configure({ action: 'connect', apiKey: testKey }, { verifyScope });
  assert.equal(ai.status().connected, true);
  const raw = await readStoredText(directory, 'hosted-ai');
  assert.ok(!raw.includes(testKey));
  assert.ok(!raw.includes(env.SYLON_SECRET_KEY));
  assert.equal(JSON.parse(raw).encryptedKey.version, 1);
  assert.ok(!JSON.stringify(ai.inspect()).includes(testKey));
  assert.equal(ai.status().hasKey, undefined);
  assert.deepEqual(ai.usage().days, []);
  const answer = await ai.answer('What is the price of 18 Oak Lane?', [], callbacks);
  assert.equal(answer.provider, 'OpenAI');
  assert.equal(answer.hosted, true);
  assert.deepEqual(answer.sources, [{ key: 'listing/oak', contact: '18 Oak Lane', page: 'listings', recordId: 'oak' }]);
  assert.equal(ai.usage({ manage: true }).days[0].requests, 2);
  assert.equal(ai.usage({ manage: true }).days[0].inputTokens, 200);
  const reopened = await openHostedAI({ directory, store, env, fetchResponse });
  assert.equal(reopened.status().connected, true);
  await reopened.answer('18 Oak Lane', [], callbacks);
  assert.equal(reopened.usage({ manage: true }).days[0].requests, 3);
}));

test('hosted keys require encrypted storage or a server environment key; models and limits are bounded', async () => fixture(async ({ directory, store }) => {
  let calls = 0;
  const fetchResponse = async () => { calls++; return response(); };
  const ai = await openHostedAI({ directory, store, env: {}, fetchResponse });
  await assert.rejects(ai.configure({ action: 'connect', apiKey: testKey }, { verifyScope }), /private AI storage key/);
  assert.equal(calls, 0);
  await assert.rejects(ai.configure({ action: 'connect', apiKey: testKey, model: 'expensive-model' }, { verifyScope }), error => error.status === 400);
  await assert.rejects(ai.configure({ action: 'limits', monthlyBudgetUsd: 50 }, { verifyScope }), error => error.status === 400);
  await assert.rejects(ai.configure({ action: 'limits', dailyLimit: 101 }, { verifyScope }), error => error.status === 400);
  await assert.rejects(ai.configure({ action: 'connect', apiKey: testKey }), error => error.status === 403);
  const environmentAI = await openHostedAI({ directory, store, env: { OPENAI_API_KEY: testKey }, fetchResponse });
  await environmentAI.configure({ action: 'connect', monthlyBudgetUsd: 0.29 }, { verifyScope });
  assert.equal(environmentAI.inspect().keyOnServer, true);
  assert.equal(environmentAI.inspect().canSaveKey, false);
  assert.equal(environmentAI.inspect().monthlyBudgetUsd, 0.29);
  assert.ok(!(await readStoredText(directory, 'hosted-ai')).includes(testKey));
}));

test('failed synthetic connection never saves a replacement key or provider error body', async () => fixture(async ({ directory, store }) => {
  const ai = await openHostedAI({ directory, store, env, fetchResponse: async () => new Response('secret echo ' + testKey, { status: 401 }) });
  await assert.rejects(ai.configure({ action: 'connect', apiKey: testKey }, { verifyScope }), error => error.status === 503 && !error.message.includes(testKey));
  assert.equal(ai.status().enabled, false);
  assert.equal(ai.inspect().hasKey, false);
  assert.ok(!JSON.stringify(ai.status()).includes(testKey));
  assert.ok(!(await readStoredText(directory, 'hosted-ai')).includes(testKey));
  assert.equal(ai.usage({ manage: true }).days[0].failures, 1);
}));

test('answers require scoped snapshots and exclude unapproved, deleted and out-of-scope facts', async () => fixture(async ({ directory, store, callbacks }) => {
  await store.update(state => {
    state.contacts.push({ id: 'visible', name: 'Allowed person', notes: 'Allowed notes' }, { id: 'private', name: 'Private person', notes: 'Private notes' });
    state.leads.push({ id: 'removed', name: 'Deleted person', kind: 'enquiry', deletedAt: '2026-01-01' });
    state.whatsappThreads.push(...['approved', 'unapproved', 'excluded'].map(id => ({ id, contact: id + ' WhatsApp',
      brainAccess: id === 'unapproved' ? undefined : 'approved', excluded: id === 'excluded',
      messages: [{ direction: 'incoming', type: 'text', text: id + ' message', at: '2026-12-04T09:00:00Z' }] })));
  });
  let calls = 0;
  const ai = await openHostedAI({ directory, store, env, fetchResponse: provider(input => {
    calls++;
    const evidence = JSON.stringify(input.evidence);
    assert.ok(!evidence.includes('Private person'));
    assert.ok(!evidence.includes('Deleted person'));
    assert.ok(!evidence.includes('unapproved message'));
    assert.ok(!evidence.includes('excluded message'));
    assert.ok(evidence.includes('approved message'));
    const overview = input.evidence.find(row => row.ref && row.contacts !== undefined);
    assert.equal(overview.contacts, 1);
    return response('Allowed records are available.', [input.evidence[0].ref]);
  }) });
  await ai.configure({ action: 'connect', apiKey: testKey }, { verifyScope });
  await assert.rejects(ai.answer('briefing'), error => error.status === 403);
  await assert.rejects(ai.answer('briefing', [], { ...callbacks, verifyScope() { throw new HttpError(403, 'Access revoked.'); } }), error => error.status === 403);
  const scoped = () => { const state = store.snapshot(); state.contacts = state.contacts.filter(row => row.id === 'visible'); return state; };
  await ai.answer('Briefing about all contacts and WhatsApp messages', [], { ...callbacks, snapshot: scoped });
  assert.equal(calls, 1);
}));

test('changed records and revoked roles discard a provider answer before it reaches the caller', async () => fixture(async ({ directory, store, callbacks }) => {
  let revoke = false;
  let changed = false;
  const ai = await openHostedAI({ directory, store, env, fetchResponse: provider(async ({ evidence }) => {
    if (!changed) { changed = true; await store.update(state => { state.listings[0].price++; }); }
    else revoke = true;
    return response('An answer that must be discarded.', [evidence.find(row => row.title === '18 Oak Lane').ref]);
  }) });
  await ai.configure({ action: 'connect', apiKey: testKey }, { verifyScope });
  await assert.rejects(ai.answer('18 Oak Lane', [], callbacks), error => error.status === 409);
  await assert.rejects(ai.answer('18 Oak Lane', [], { ...callbacks, verifyScope() { if (revoke) throw new HttpError(403, 'Access revoked.'); } }), error => error.status === 403);
}));

test('one pending answer prevents simultaneous spend and disconnect cancels its result', async () => fixture(async ({ directory, store, callbacks }) => {
  let started;
  const began = new Promise(resolve => { started = resolve; });
  let finish;
  const held = new Promise(resolve => { finish = resolve; });
  const ai = await openHostedAI({ directory, store, env, fetchResponse: provider(async ({ evidence }) => {
    started(); await held;
    return response('Old answer.', [evidence.find(row => row.title === '18 Oak Lane').ref]);
  }) });
  await ai.configure({ action: 'connect', apiKey: testKey }, { verifyScope });
  const first = ai.answer('18 Oak Lane', [], callbacks);
  await began;
  await assert.rejects(ai.answer('18 Oak Lane', [], callbacks), error => error.status === 409);
  await ai.configure({ action: 'disconnect' }, { verifyScope });
  finish();
  await assert.rejects(first, error => error.status === 409);
  assert.equal(ai.status().enabled, false);
  assert.equal(ai.inspect().hasKey, false);
  assert.equal(ai.usage({ manage: true }).days[0].requests, 2);
}));

test('the spend lock is held even while initial access verification is awaiting', async () => fixture(async ({ directory, store, callbacks }) => {
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const ai = await openHostedAI({ directory, store, env, fetchResponse: provider(({ evidence }) => response('Allowed.', [evidence[0].ref])) });
  await ai.configure({ action: 'connect', apiKey: testKey }, { verifyScope });
  const first = ai.answer('18 Oak Lane', [], { ...callbacks, verifyScope: () => hold });
  await assert.rejects(ai.answer('18 Oak Lane', [], callbacks), error => error.status === 409);
  release();
  await first;
  assert.equal(ai.usage({ manage: true }).days[0].requests, 2);
}));

test('daily and monthly reservations are enforced before network and persist over restart', async () => fixture(async ({ directory, store, callbacks }) => {
  let calls = 0;
  const fetchResponse = provider(({ evidence }) => {
    calls++;
    return response('Allowed answer.', [evidence.find(row => row.title === '18 Oak Lane').ref], null);
  });
  const ai = await openHostedAI({ directory, store, env, fetchResponse });
  await ai.configure({ action: 'connect', apiKey: testKey, dailyLimit: 1 }, { verifyScope });
  await assert.rejects(ai.answer('18 Oak Lane', [], callbacks), error => error.status === 429);
  assert.equal(calls, 0);
  await ai.configure({ action: 'limits', dailyLimit: 100, monthlyBudgetUsd: 0.05 }, { verifyScope });
  let limited = false;
  for (let index = 0; index < 100; index++) {
    try { await ai.answer('18 Oak Lane', [], callbacks); }
    catch (error) { assert.equal(error.status, 429); assert.match(error.message, /monthly/); limited = true; break; }
  }
  assert.equal(limited, true);
  const before = calls;
  const reopened = await openHostedAI({ directory, store, env, fetchResponse });
  await assert.rejects(reopened.answer('18 Oak Lane', [], callbacks), error => error.status === 429);
  assert.equal(calls, before);
  assert.ok(reopened.usage({ manage: true }).estimatedCostUsd <= 0.05);
}));

test('unverifiable citations, incomplete and oversized output fail safely; no evidence never invents facts', async () => fixture(async ({ directory, store, callbacks }) => {
  let variant = 'citation';
  const ai = await openHostedAI({ directory, store, env, fetchResponse: provider(() => {
    if (variant === 'citation') return response('Invented fact.', [999]);
    if (variant === 'incomplete') return Response.json({ status: 'incomplete', output: [] });
    if (variant === 'oversized') return new Response('x'.repeat(65_537));
    return response('An unsupported claim.', []);
  }) });
  await ai.configure({ action: 'connect', apiKey: testKey }, { verifyScope });
  await assert.rejects(ai.answer('18 Oak Lane', [], callbacks), /verify the records/);
  variant = 'incomplete';
  await assert.rejects(ai.answer('18 Oak Lane', [], callbacks), /finish that answer/);
  variant = 'oversized';
  await assert.rejects(ai.answer('18 Oak Lane', [], callbacks), /oversized response/);
  variant = 'noEvidence';
  const result = await ai.answer('18 Oak Lane', [], callbacks);
  assert.match(result.answer, /enough allowed workspace information/);
  assert.deepEqual(result.sources, []);
}));

test('connection tests recheck management access before saving credentials', async () => fixture(async ({ directory, store }) => {
  let revoked = false;
  const ai = await openHostedAI({ directory, store, env, fetchResponse: async () => { revoked = true; return response(); } });
  await assert.rejects(ai.configure({ action: 'connect', apiKey: testKey }, { verifyScope() {
    if (revoked) throw new HttpError(403, 'Access revoked.');
  } }), error => error.status === 403);
  assert.equal(ai.inspect().hasKey, false);
  assert.equal(ai.status().enabled, false);
}));
