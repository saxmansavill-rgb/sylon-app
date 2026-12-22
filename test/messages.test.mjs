import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { mayOpenExternally } from '../desktop/external-links.mjs';
import { readEnquiry } from '../public/paste-enquiry.js';
import { linkLimit, sendLink } from '../public/send-links.js';
import '../src/features.mjs';
import { composeMessages, composeShare, fill, looksLikeAddress, rands, starters } from '../src/messages.mjs';
import { actorFor } from '../src/permissions.mjs';

const listings = [
  { id: 'oak', title: '12 Fictional Oak Road', area: 'Sea Point', property24Url: 'https://www.property24.com/for-sale/sea-point/cape-town/115000111', status: 'Active', price: 1250000, bedrooms: 3, bathrooms: 2, sizeM2: 120, description: 'Sunny & quiet "gem" #1 with 🌿.\nWalk to the sea.', sellerId: 'secret-seller', photo: null },
  { id: 'villa', title: 'Protea Villa', area: 'Gardens', status: 'Draft', price: 0 }
];
const owner = actorFor({ id: 'local' });
const state = (extra = {}) => ({ calendar: [], replyTemplates: [], listings, listingOffers: [{ id: 'oak', offer: 'buy' }], mandates: [], leads: [], contacts: [], ...extra });
const noGaps = text => {
  assert.doesNotMatch(text, /[{}«»]|undefined|null|NaN/);
  assert.doesNotMatch(text, /[^\n] {2,}|\s[,.?!]|\bof [.,]|\bon [.,]/);
};

test('every starter reads properly with and without the details', () => {
  const full = composeMessages(state({ calendar: [{ id: 'v', kind: 'Viewing', status: 'Scheduled', date: '2027-01-05', time: '10:00', contactId: 'c', listingId: 'oak', ownerId: 'local' }] }),
    owner, { person: 'Thandi Nkosi', contactId: 'c', listing: listings[0], agent: 'Sipho Fictional', now: new Date('2027-01-01T08:00:00Z') });
  assert.equal(full.length, starters.length);
  for (const row of full) { noGaps(row.text); assert.match(row.text, /^Hi Thandi,\n\n/); assert.match(row.text, /Sipho Fictional/); }
  assert.match(full.find(row => row.id === 'confirm').text, /viewing of 12 Fictional Oak Road on Tuesday,? 5 January at 10:00/);
  const bare = composeMessages(state(), owner, { person: '', agent: '' });
  for (const row of bare) { noGaps(row.text); assert.match(row.text, /^Hi there,/); assert.match(row.text, /Kind regards$/); }
});

test('sending a listing leaves a street address out and keeps the link', () => {
  const row = composeMessages(state(), owner, { person: 'Ann', listing: listings[0], agent: 'Sipho' }).find(entry => entry.id === 'listing');
  assert.match(row.text, /3 bedroom property in Sea Point, Sea Point, R1 250 000/);
  assert.doesNotMatch(row.text + row.subject, /Oak Road/);
  assert.match(row.text, /115000111$/);
});

test('a saved template with a starter’s name replaces its words, the person’s own first', () => {
  const template = (ownerId, text, shared, name = 'checking in') => ({ id: randomUUID(), ownerId, shared, name, text });
  const rows = [template('boss', 'Agency words {{contact}}', true), template('other', 'Private to someone else', false)];
  const pick = list => composeMessages(state({ replyTemplates: list }), actorFor({ id: 'kai', role: 'agent', agency: true, members: [{ id: 'kai' }] }), { person: 'Ann B', agent: 'Kai' });
  assert.equal(pick(rows).find(row => row.id === 'checkin').text, 'Agency words Ann');
  assert.equal(pick([...rows, template('kai', 'My words', false)]).find(row => row.id === 'checkin').text, 'My words');
  const extra = pick([template('boss', 'Hello {{contact}}, about {{listing}} on {{viewing}}.\n{{agent}}', true, 'Our own')]).at(-1);
  assert.equal(extra.name, 'Our own');
  assert.equal(extra.text, 'Hello Ann, about the property at a time that suits you.\nKai');
});

test('filling never leaves a placeholder', () => {
  assert.equal(fill('Hi {{ contact }} {{unknown}}\n{{agent}}', {}).text, 'Hi there');
});

test('share text has the listing and never the seller or an unticked address', () => {
  assert.equal(rands(1250000), 'R1 250 000');
  const hidden = composeShare(state(), listings[0], { agent: 'Sipho' });
  assert.equal(hidden.text, '3 bedroom property in Sea Point\nSea Point\nR1 250 000\n3 bedrooms · 2 bathrooms · 120 m²\n\n' + listings[0].description + '\n\n' + listings[0].property24Url + '\n\nSipho');
  assert.doesNotMatch(JSON.stringify({ ...hidden, listingName: '' }), /Oak Road|secret-seller/);
  assert.match(composeShare(state(), listings[0], { address: true }).text, /^12 Fictional Oak Road\n/);
  const draft = composeShare(state({ listingOffers: [{ id: 'villa', offer: 'rent' }] }), listings[1], {});
  assert.equal(draft.text, 'Protea Villa\nGardens\nPrice on request');
  assert.match(draft.warnings.join(), /Draft/);
  assert.ok(composeShare(state(), { ...listings[1], price: 1, description: 'long word '.repeat(900) }, {}).text.length < 1100);
  for (const value of ['12 Oak Road', 'Unit 4 The Palms', 'Kloofstraat', 'Fynbos Lane']) assert.equal(looksLikeAddress(value), value !== 'Kloofstraat', value);
});

test('the text arrives whole through the desktop app’s link rules', () => {
  const text = 'Line 1 & line 2\n\n#3 "quoted" \'single\' 🌿 100% + ? =';
  const whatsapp = sendLink('whatsapp', { to: '27825550100', text });
  const email = sendLink('email', { to: 'thandi+home@example.test', subject: 'A & B #1', text });
  for (const link of [whatsapp, email]) { assert.equal(link.fits, true); assert.equal(mayOpenExternally(new URL(link.url)), true); }
  assert.equal(new URL(whatsapp.url).searchParams.get('text'), text);
  const query = Object.fromEntries(new URL(email.url).search.slice(1).split('&').map(part => part.split('=').map(decodeURIComponent)));
  assert.deepEqual(query, { subject: 'A & B #1', body: text.replace(/\n/g, '\r\n') });
  assert.equal(new URL(sendLink('whatsapp', { text }).url).pathname, '/');
  const long = sendLink('whatsapp', { to: '27825550100', text: '🌿'.repeat(400) });
  assert.deepEqual([long.fits, long.url.length < linkLimit], [false, true]);
  assert.doesNotThrow(() => sendLink('email', { to: 'a@b.test', text: 'half \ud83c' }));
});

test('a pasted WhatsApp message gives the name, number and listing', () => {
  const read = readEnquiry('[10:15, 22/12/2026] Thandi Nkosi: Hi, is 12 Fictional Oak Road still available?\n[10:16, 22/12/2026] Thandi Nkosi: My number is 082 555 0123', listings);
  assert.deepEqual([read.name, read.phone, read.listingId], ['Thandi Nkosi', '082 555 0123', 'oak']);
  const unsaved = readEnquiry('22/12/2026, 10:15 - +27 82 555 0124: Hello, my name is Ben Fictional and I saw ref 115000111', listings);
  assert.deepEqual([unsaved.name, unsaved.phone, unsaved.listingId], ['Ben Fictional', '+27 82 555 0124', 'oak']);
});

test('a pasted portal email gives the person, not the portal', () => {
  const read = readEnquiry('From: Property24 <no-reply@property24.com>\nYou have a new enquiry\n\n*Name:* Sam Example\n*Contact Number:* (083) 555-0125\n*Email:* sam@example.test\nWeb reference: 115000111\nRegards,\nThe Property24 team', listings);
  assert.deepEqual([read.name, read.phone, read.email, read.listingId], ['Sam Example', '(083) 555-0125', 'sam@example.test', 'oak']);
  const split = readEnquiry('First name\nLee\nSurname\nTest\nCell\n0825550126\nE-mail\nLEE@example.test', listings);
  assert.deepEqual([split.name, split.phone, split.email], ['Lee Test', '0825550126', 'lee@example.test']);
});

test('a phone number with a slip in it is shown for correcting, never dropped', () => {
  for (const [text, typed] of [['Hi, call me on 082 555 012 please', '082 555 012'], ['Phone: 08255501234', '08255501234'], ['Cell: +27 82 555 012', '+27 82 555 012']]) {
    const read = readEnquiry(text, listings);
    assert.deepEqual([read.phone, read.incompletePhone, read.found], ['', typed, true], text);
  }
  assert.equal(readEnquiry('Call 082 555 0123 or 082 555 012', listings).incompletePhone, '');
  for (const typed of ['+27 (0)82 555 0123', '+27 082 555 0123', '0027 82 555 0123', '+44 20 7946 0123', '+264 81 555 0123']) {
    assert.deepEqual([readEnquiry('Reach me on ' + typed, listings).phone, readEnquiry('Reach me on ' + typed, listings).incompletePhone], [typed, ''], typed);
  }
  for (const text of ['Viewing on 05-01-2027 at 10:15', 'on 05 01 2027', 'R1 250 000', 'Ref 0/12345678', 'erf 012345', 'It is erf 1234567']) assert.equal(readEnquiry(text, listings).incompletePhone, '', text);
});

test('nothing found is said so, and hostile text is only text', () => {
  for (const text of ['', 'Is it still available?', 'Ref 1150001119 on 2026-12-22 for R1 250 000', '<script>alert(1)</script>']) assert.equal(readEnquiry(text, listings).found, false, text);
  const read = readEnquiry('Name: <img src=x onerror=alert(1)>\nName: {{contact}}\u202e', listings);
  assert.doesNotMatch(read.name, /[<>\u202e]/);
  const started = Date.now();
  readEnquiry('a.'.repeat(6000) + '@ ' + '0 '.repeat(3000), listings);
  assert.ok(Date.now() - started < 1000);
  assert.equal(readEnquiry('Protea Villa or 12 Fictional Oak Road?', listings).listingId, '');
});

test('enquiry source, duplicates, logging and sharing are decided by the server for each role', { timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-messages-'));
  const operator = randomUUID() + randomUUID();
  const server = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory, SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, OPENAI_API_KEY: '', SYLON_PILOT_WHATSAPP_FILE: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [line] = await once(createInterface({ input: server.stdout }), 'line');
    const address = line.split(' · ')[1];
    const call = (path, method = 'GET', body, headers = {}) => fetch(address + '/api/' + path, { method,
      headers: body ? { 'Content-Type': 'application/json', ...headers } : headers, body: body && JSON.stringify(body) });
    const api = async (path, method, body, who, code = 200) => {
      const response = await call(path, method, body, who?.headers);
      assert.equal(response.status, code, method + ' ' + path + ' as ' + (who?.name ?? 'operator') + ': ' + await response.clone().text());
      return response.json();
    };
    const accept = async (token, name) => {
      const response = await call('session/accept-invite', 'POST', { name, token, password: 'Fictional fixture password' });
      const { account, workspace } = await response.json();
      return { id: account.id, name, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': workspace.id } };
    };
    const pat = await accept((await api('pilot/invites', 'POST', { email: 'pat@example.test' }, { headers: { Authorization: 'Bearer ' + operator } }, 201)).token, 'Pat Fictional');
    await api('agency', 'POST', { action: 'create', name: 'Fictional Realty' }, pat, 201);
    pat.headers['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { headers: { Cookie: pat.headers.Cookie } })).workspace.id;
    const branchId = (await api('agency', 'GET', undefined, pat)).agency.branches[0].id;
    const invite = async (name, role) => accept((await api('agency/invites', 'POST', { email: name.split(' ')[0].toLowerCase() + '@example.test', role, branchId }, pat, 201)).token, name);
    const amy = await invite('Amy Fictional', 'agent');
    const ned = await invite('Ned Fictional', 'agent');
    const rory = await invite('Rory Fictional', 'read-only');

    const listing = (await api('listings', 'POST', { title: '9 Fictional Kloof Street', area: 'Gardens', price: 2000000, status: 'Active' }, amy, 201)).savedId
      ?? (await api('listings', 'GET', undefined, amy)).rows[0].id;
    await api('leads', 'POST', { name: 'Bad Source', source: 'Carrier pigeon', externalId: 'bad-1' }, amy, 400);
    const { id } = await api('leads', 'POST', { name: 'Thandi Fictional', phone: '082 555 0111', source: 'Show day', listingId: listing, consent: true, externalId: 'msg-1' }, amy, 201);
    const enquiry = await api('leads/' + id, 'GET', undefined, amy);
    assert.equal(enquiry.lead.source, 'Show day');
    assert.equal((await api('people/' + enquiry.lead.contactId, 'GET', undefined, amy)).contact.source, 'Show day');

    const duplicate = await api('leads/duplicates', 'POST', { phone: '+27825550111' }, ned);
    assert.deepEqual(duplicate.matches.map(row => [row.name, row.by]), [['Thandi Fictional', 'phone number']]);
    assert.deepEqual((await api('leads/duplicates', 'POST', { phone: 'nonsense', email: '' }, amy)).matches, []);
    await api('leads/duplicates', 'POST', { phone: '0825550111' }, rory, 403);

    const mine = await api('features/messages/lead/' + id + '?me=Someone+Else', 'GET', undefined, amy);
    assert.match(mine.messages[0].text, /^Hi Thandi,[\s\S]*9 Fictional Kloof Street[\s\S]*Amy Fictional$/);
    assert.equal(mine.needsName, false);
    assert.equal(mine.canLog, true);
    // Answering their enquiry needs no marketing permission, so nothing warns about it here.
    assert.deepEqual(mine.flags, []);
    // Another agent cannot see Amy's enquiry, and read-only members send nothing.
    await api('features/messages/lead/' + id, 'GET', undefined, ned, 404);
    await api('features/messages/lead/' + id, 'GET', undefined, rory, 403);
    await api('features/messages/share/' + listing, 'GET', undefined, rory, 403);
    await api('features/messages/share/nothing', 'GET', undefined, ned, 404);
    const shared = await api('features/messages/share/' + listing, 'GET', undefined, ned);
    assert.doesNotMatch(shared.text, /Kloof/);
    assert.match(shared.text, /R2 000 000[\s\S]*Ned Fictional$/);

    await api('leads/' + id, 'POST', { action: 'log-contact', channel: 'Carrier pigeon' }, amy, 400);
    await api('leads/' + id, 'POST', { action: 'log-contact', channel: 'WhatsApp' }, ned, 404);
    await api('leads/' + id, 'POST', { action: 'log-contact', channel: 'WhatsApp' }, rory, 403);
    await api('leads/' + id, 'POST', { action: 'log-contact', channel: 'WhatsApp' }, amy);
    const logged = await api('leads/' + id, 'GET', undefined, amy);
    assert.equal(logged.lead.status, 'open');
    assert.ok(logged.lead.firstResponseAt);
    assert.equal(logged.lead.history.at(-1).reason, 'Contacted by WhatsApp');
    assert.equal((await api('leads?filter=', 'GET', undefined, amy)).answer.total, 0);
    // Declined while the enquiry is open: it can still be answered, and nothing else is offered.
    await api('features/marketing/contact/' + enquiry.lead.contactId, 'PUT', { status: 'declined', how: 'phone' }, amy);
    const answers = await api('features/messages/lead/' + id, 'GET', undefined, amy);
    assert.deepEqual(answers.messages.map(row => row.id), ['enquiry', 'confirm', 'after']);
    assert.match(answers.reach.note, /send nothing else/);
    await api('leads/' + id, 'POST', { action: 'worked' }, amy);
    assert.equal((await api('leads/' + id, 'GET', undefined, amy)).lead.firstResponseAt, logged.lead.firstResponseAt);

    // Declined: refused for messages and for sharing with that person, exactly as the buttons are.
    await api('features/marketing/contact/' + enquiry.lead.contactId, 'PUT', { status: 'declined', how: 'phone' }, amy);
    for (const path of ['lead/' + id, 'contact/' + enquiry.lead.contactId, 'share/' + listing + '?contact=' + enquiry.lead.contactId]) {
      const refused = await api('features/messages/' + path, 'GET', undefined, amy, 403);
      assert.match(refused.error, /declined/);
    }
  } finally {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
    await rm(directory, { recursive: true, force: true });
  }
});
