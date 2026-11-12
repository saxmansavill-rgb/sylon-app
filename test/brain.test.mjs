import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBrain } from '../src/brain.mjs';
import { openStore } from '../src/store.mjs';
import { createWhatsApp } from '../src/whatsapp.mjs';

const timestamp = '2026-11-09T08:30:00.000Z';
const credentials = {
  OPENAI_API_KEY: 'fictional-test-key',
  SYLON_AI_DAILY_REQUESTS: '3',
  WHATSAPP_APP_SECRET: 'fictional-test-secret',
  WHATSAPP_VERIFY_TOKEN: 'fictional-test-verify',
  WHATSAPP_PHONE_NUMBER_ID: '12345'
};

function response(value) {
  return Response.json({
    status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }],
    usage: { input_tokens: 120, output_tokens: 38 }
  });
}

function thread(id, contact, text, brainAccess) {
  return { id, contact, brainAccess, messages: [{ id: 'initial-' + id, direction: 'incoming', type: 'text', text, at: timestamp }] };
}

test('the shared brain limits requests to approved workspace context and persists usage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sylon-brain-'));
  try {
    const store = await openStore(join(root, 'first'), { demo: false });
    const second = await openStore(join(root, 'second'), { demo: false });
    await store.update(workspace => {
      workspace.whatsappThreads.push(
        thread('buyer', 'Amira Jacobs', 'Can we see Oak Lane on Tuesday afternoon?', 'approved'),
        thread('private', 'Personal Contact', 'Private weekend plans at Blue Cafe', 'excluded'),
        thread('unapproved', 'Unknown Sender', 'Do not send this message to the model', undefined)
      );
    });
    await second.update(workspace => {
      workspace.whatsappThreads.push(thread('other', 'Second Account Buyer', 'Confidential Oak Lane offer', 'approved'));
    });
    const requests = [];
    const provider = async (url, options) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.equal(options.headers.Authorization, 'Bearer fictional-test-key');
      const body = JSON.parse(options.body);
      assert.equal(body.model, 'gpt-6-luna');
      assert.equal(body.store, false);
      assert.equal(body.max_output_tokens, 650);
      requests.push(body);
      return response({ answer: 'Amira asked about a Tuesday afternoon viewing. A time hasn’t been confirmed.', sources: [1] });
    };
    const brain = createBrain({ store, env: credentials, fetchResponse: provider });
    assert.equal((await brain.answer('What is the capital of France?')).sources.length, 0);
    assert.equal((await brain.answer('What did Unknown Sender say?')).sources.length, 0);
    assert.equal(requests.length, 0);
    assert.deepEqual((await brain.answer('What did Amira Jacobs ask?', [], () => [])).sources, []);
    assert.equal(requests.length, 0);
    const answer = await brain.answer('What happened over the weekend?', ['private', 'other']);
    assert.deepEqual(answer.sources, [{ threadId: 'buyer', contact: 'Amira Jacobs' }]);
    assert.match(answer.answer, /Tuesday afternoon/);
    assert.match(requests[0].input, /Oak Lane/);
    assert.doesNotMatch(requests[0].input, /Blue Cafe|Unknown Sender|Confidential/);
    assert.equal((await brain.answer('What time?', ['buyer'])).sources[0].threadId, 'buyer');
    const wrongSource = createBrain({ store, env: credentials, fetchResponse: async () => response({ answer: 'Unverified answer', sources: [99] }) });
    assert.deepEqual((await wrongSource.answer('Tell me about Amira Jacobs')).sources, []);
    await assert.rejects(brain.answer('What did Amira Jacobs ask?'), error => error.status === 429);
    const reopened = await openStore(join(root, 'first'), { demo: false });
    const restored = createBrain({ store: reopened, env: credentials, fetchResponse: provider });
    const [usage] = restored.usage().days;
    assert.equal(usage.requests, 3);
    assert.equal(usage.inputTokens, 360);
    assert.equal(usage.outputTokens, 114);
    assert.equal(second.snapshot().brainUsage, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('WhatsApp uses the shared brain for approved drafts and keeps urgent requests with the agent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sylon-brain-whatsapp-'));
  try {
    const store = await openStore(root);
    const requests = [];
    const brain = createBrain({ store, env: credentials, fetchResponse: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return response({ action: 'draft', text: 'The listed asking price is R 3 450 000.' });
    } });
    const whatsapp = createWhatsApp({ store, env: credentials, brain, fetchMessage: async () => assert.fail('Unexpected send') });
    const receive = async (id, text) => {
      const payload = {
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ field: 'messages', value: {
          metadata: { phone_number_id: '12345' },
          contacts: [{ wa_id: '15550100001', profile: { name: 'Amira Jacobs' } }],
          messages: [{ id, from: '15550100001', timestamp: '1794213000', type: 'text', text: { body: text } }]
        } }] }]
      };
      const body = Buffer.from(JSON.stringify(payload));
      const signature = 'sha256=' + createHmac('sha256', credentials.WHATSAPP_APP_SECRET).update(body).digest('hex');
      const receipt = await whatsapp.receive(body, signature);
      await receipt?.complete;
    };
    const current = () => store.snapshot().whatsappThreads[0];
    await receive('first', 'What is the price for 18 Kloof Street?');
    assert.equal(requests.length, 0);
    await whatsapp.action(current().id, { action: 'approve-ai' });
    await receive('second', 'Can you confirm the asking price?');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].text.format.name, 'sylon_whatsapp_draft');
    assert.doesNotMatch(requests[0].input, /15550100001|fictional-test-secret/);
    assert.equal(current().draft.generatedBy, 'model');
    await receive('second', 'Can you confirm the asking price?');
    assert.equal(requests.length, 1);
    await receive('urgent', 'Can you send the lease agreement?');
    assert.equal(requests.length, 1);
    assert.equal(current().handoff.urgent, true);
    assert.equal(current().draft, null);
    await whatsapp.action(current().id, { action: 'exclude-ai' });
    await receive('excluded', 'Can you confirm the asking price?');
    assert.equal(requests.length, 1);
    assert.deepEqual((await brain.answer('Weekend recap')).sources, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
