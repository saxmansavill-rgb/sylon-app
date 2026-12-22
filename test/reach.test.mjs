import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { mayOpenExternally } from '../desktop/external-links.mjs';
import { actorFor } from '../src/permissions.mjs';
import { answering, reachFor, whatsappDigits } from '../src/reach.mjs';
import '../src/features.mjs';
import * as marketing from '../src/marketing.mjs';
const { normalize, listValue, savePermission } = marketing;

const owner = actorFor({ id: 'local' });
const contact = (extra = {}) => ({ id: 'thandi', name: 'Fictional Thandi', phones: ['+27825550100'], emails: ['thandi@example.test'], blockedChannels: [], ...extra });
const workspace = (...contacts) => { const state = { contacts }; normalize(state); return state; };
const reach = (state, person = state.contacts[0], actor = owner) => reachFor(state, actor, { contact: person });
const offered = ({ call, whatsapp, email }) => [call, whatsapp, email].map(Boolean);
// Added the way the app adds them, so the test reads the real stored form.
const list = (state, value) => marketing.http({ method: 'POST', parts: ['add'], actor: owner, snapshot: () => state,
  update: async change => change(state, owner), input: async () => ({ values: value }), reply() {} });

test('a contact with no restrictions can be called, messaged and emailed', () => {
  assert.deepEqual(reach(workspace(contact())), { call: '+27825550100', whatsapp: '27825550100', email: 'thandi@example.test', note: '' });
});

test('a channel the contact has blocked is not offered', () => {
  for (const [channel, expected] of [['Phone', [false, true, true]], ['WhatsApp', [true, false, true]], ['Email', [true, true, false]], ['SMS', [true, true, true]]]) {
    assert.deepEqual(offered(reach(workspace(contact({ blockedChannels: [channel] })))), expected, channel);
  }
});

test('a block on another record with the same number or address still counts', () => {
  const state = workspace(contact(), { id: 'copy', phones: ['+27825550100'], emails: [], blockedChannels: ['WhatsApp'] });
  assert.equal(reach(state).whatsapp, '');
  // An enquiry that was never linked to a contact is matched by its own details.
  assert.equal(reachFor(state, owner, { phones: ['082 555 0100'] }).whatsapp, '');
});

test('nothing is offered for someone who declined marketing', () => {
  const state = workspace(contact());
  savePermission(state, actorFor({ id: 'local' }), 'thandi', { status: 'declined', how: 'phone' });
  assert.deepEqual(offered(reach(state)), [false, false, false]);
  savePermission(state, owner, 'thandi', { status: 'agreed', how: 'phone' });
  assert.deepEqual(offered(reach(state)), [true, true, true]);
});

test('nothing is offered for a number on the do-not-contact list', async () => {
  const state = workspace(contact());
  await list(state, listValue('0825550100'));
  assert.deepEqual(offered(reach(state)), [false, false, false]);
  assert.match(reach(state).note, /do-not-contact/);
});

test('an open enquiry can always be answered, except on a channel they blocked', async () => {
  const lead = { kind: 'enquiry', status: 'open' };
  assert.equal(answering(lead), true);
  for (const other of [undefined, { ...lead, status: 'worked' }, { ...lead, deletedAt: '2026-12-22' }, { ...lead, kind: 'view' }]) assert.equal(Boolean(answering(other)), false);
  const state = workspace(contact({ blockedChannels: ['WhatsApp'] }));
  savePermission(state, owner, 'thandi', { status: 'declined', how: 'phone' });
  const answer = () => reachFor(state, owner, { contact: state.contacts[0], answering: true });
  assert.deepEqual(offered(answer()), [true, false, true]);
  assert.equal(answer().answerOnly, true);
  assert.match(answer().note, /declined\. Answer this enquiry, and send nothing else\. Asked not to be contacted by WhatsApp\./);
  await list(state, listValue('0825550100'));
  assert.deepEqual(offered(answer()), [true, false, true]);
  assert.match(answer().note, /do-not-contact list\. Answer/);
  assert.deepEqual(offered(reach(state)), [false, false, false]);
  const reader = actorFor({ id: 'rory', role: 'read-only', agency: true, members: [{ id: 'rory', role: 'read-only' }] });
  assert.deepEqual(offered(reachFor(state, reader, { contact: state.contacts[0], answering: true })), [false, false, false]);
});

test('a read-only member is offered nothing', () => {
  const reader = actorFor({ id: 'rory', role: 'read-only', agency: true, members: [{ id: 'rory', role: 'read-only' }] });
  assert.deepEqual(offered(reach(workspace(contact()), undefined, reader)), [false, false, false]);
});

test('local numbers become the international form and unsure ones get no WhatsApp', () => {
  assert.equal(whatsappDigits('082 555 0100'), '27825550100');
  assert.equal(whatsappDigits('+27 82 555 0100'), '27825550100');
  assert.equal(whatsappDigits('0044 20 7946 0000'), '442079460000');
  assert.equal(whatsappDigits('+27 (0)82 555 0100'), '27825550100', 'no South African number has a 0 after +27');
  for (const value of ['825550100', '27825550100', '+27 0825 550', '5550100', 'call me', '']) assert.equal(whatsappDigits(value), '', value);
});

test('the desktop app opens a plain phone number, email and secure pages only', () => {
  const allowed = value => mayOpenExternally(new URL(value));
  for (const value of ['tel:+27825550100', 'tel:0825550100', 'mailto:thandi@example.test', 'https://wa.me/27825550100']) assert.equal(allowed(value), true, value);
  for (const value of ['tel:+27%2082', 'tel:+27-82-555', 'tel:+2782;ext=1', 'tel:*123#', 'tel:', 'tel://host/1', 'sms:+27825550100', 'http://example.test',
    'https://user:pass@example.test', 'file:///etc/passwd', 'javascript:alert(1)', 'facetime:+27825550100', 'smb://host']) assert.equal(allowed(value), false, value);
});

test('the enquiry and contact routes give the server’s answer', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-reach-'));
  const server = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_MODE: 'demo', SYLON_DATA_DIR: directory, OPENAI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [line] = await once(createInterface({ input: server.stdout }), 'line');
    const api = async (path, method = 'GET', body, headers = {}) => {
      const response = await fetch(line.split(' · ')[1] + '/api/' + path, { method,
        headers: body ? { 'Content-Type': 'application/json', ...headers } : headers, body: body && JSON.stringify(body) });
      assert.ok(response.ok, path + ' ' + response.status);
      return response.json();
    };
    const { id } = await api('leads', 'POST', { name: 'Fictional Buyer', phone: '082 555 0111', email: 'buyer@example.test', consent: true, externalId: 'reach-1' });
    const enquiry = await api('leads/' + id);
    assert.deepEqual(enquiry.reach, { call: '+27825550111', whatsapp: '27825550111', email: 'buyer@example.test', note: '' });
    assert.equal(enquiry.lead.status, 'open');
    const person = await api('people/' + enquiry.lead.contactId);
    await api('people/' + person.contact.id, 'PUT', { ...person.contact, blockedChannels: ['WhatsApp', 'Email'] }, { 'If-Match': '"' + person.version + '"' });
    for (const path of ['leads/' + id, 'people/' + person.contact.id]) {
      const { reach } = await api(path);
      assert.deepEqual([reach.call, reach.whatsapp, reach.email], ['+27825550111', '', ''], path);
    }
    // Looking at the buttons never marks the enquiry worked.
    assert.equal((await api('leads/' + id)).lead.status, 'open');
  } finally {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
    await rm(directory, { recursive: true, force: true });
  }
});
