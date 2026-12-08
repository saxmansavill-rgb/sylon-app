import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { gmailConfirmation, htmlToText, mailbox, parseInboundEmail, verifyResendSignature } from '../src/inbound-email.mjs';

const secret = 'whsec_' + Buffer.from('test-only-webhook-signing-key').toString('base64');
const sign = (id, stamp, body, key = secret) => 'v1,' + createHmac('sha256', Buffer.from(key.slice(6), 'base64')).update(id + '.' + stamp + '.' + body).digest('base64');

test('Resend webhook signatures are checked with the whsec key and a five-minute window', () => {
  const body = Buffer.from('{"type":"email.received"}');
  const now = 1_800_000_000_000, stamp = String(now / 1000);
  const headers = { 'svix-id': 'msg_1', 'svix-timestamp': stamp, 'svix-signature': 'v1,bad ' + sign('msg_1', stamp, body) };
  assert.equal(verifyResendSignature(secret, headers, body, now), true);
  assert.equal(verifyResendSignature(secret, headers, Buffer.from('{"type":"tampered"}'), now), false);
  assert.equal(verifyResendSignature(secret, headers, body, now + 301_000), false);
  assert.equal(verifyResendSignature('whsec_' + Buffer.from('other').toString('base64'), headers, body, now), false);
  assert.equal(verifyResendSignature(secret, { ...headers, 'svix-signature': undefined }, body, now), false);
});

test('labelled portal emails become complete enquiries, including HTML tables', () => {
  const html = '<table><tr><td>Name:</td><td>Thandi Fictional</td></tr><tr><td>Contact number</td><td>082 555 0101</td></tr>' +
    '<tr><td>E-mail</td><td><a href="mailto:thandi@example.test">thandi@example.test</a></td></tr><tr><td>Web reference</td><td>L-204</td></tr>' +
    '<tr><td>Message</td><td>Is the flat still available to rent?</td></tr></table><style>td{}</style>';
  const lead = parseInboundEmail({ from: 'no-reply@portal.example.test', subject: 'New enquiry', text: htmlToText(html) });
  assert.equal(lead.unparsed, undefined);
  assert.equal(lead.name, 'Thandi Fictional');
  assert.equal(lead.email, 'thandi@example.test');
  assert.equal(lead.phone, '082 555 0101');
  assert.equal(lead.listingId, 'L-204');
  assert.equal(lead.type, 'Tenant');
  assert.equal(lead.message, 'Is the flat still available to rent?');
});

test('direct and manually forwarded emails use the client as the sender; agents and robots go to review', () => {
  const direct = parseInboundEmail({ from: '"Sam Buyer" <Sam@Example.test>', subject: 'Viewing on Saturday?', text: 'Hi, can I view the house?' });
  assert.deepEqual([direct.name, direct.email, direct.type], ['Sam Buyer', 'sam@example.test', 'Buyer']);
  assert.match(direct.message, /^Subject: Viewing on Saturday\?\n\nHi, can I view/);
  const forwarded = parseInboundEmail({ from: 'Agent <agent@agency.test>', subject: 'Fwd: Flat', teamEmails: ['agent@agency.test'],
    text: 'FYI\n\n---------- Forwarded message ---------\nFrom: Lee Client <lee@example.test>\nDate: Mon\nSubject: Flat\n\n> Is it pet friendly?' });
  assert.deepEqual([forwarded.name, forwarded.email], ['Lee Client', 'lee@example.test']);
  assert.equal(parseInboundEmail({ from: 'agent@agency.test', text: 'Note to self', teamEmails: ['agent@agency.test'] }).unparsed, true);
  assert.equal(parseInboundEmail({ from: 'noreply@portal.example.test', text: 'Someone viewed a listing' }).unparsed, true);
  assert.deepEqual(mailbox('plain@example.test'), { name: '', email: 'plain@example.test' });
});

test('Gmail forwarding confirmations surface the code and link instead of becoming enquiries', () => {
  const found = gmailConfirmation({ from: 'Gmail Team <forwarding-noreply@google.com>', subject: '(#123456789) Gmail Forwarding Confirmation - Receive Mail from agent@gmail.test',
    text: 'agent@gmail.test has requested to automatically forward mail.\nConfirmation code: 123456789\nhttps://mail-settings.google.com/mail/vf-abc123 \n' });
  assert.deepEqual(found, { code: '123456789', link: 'https://mail-settings.google.com/mail/vf-abc123', account: 'agent@gmail.test' });
  assert.equal(gmailConfirmation({ from: 'someone@example.test', subject: '(#123456789)', text: '' }), null);
});

test('inbound emails become one enquiry each; unreadable phone numbers fall back to review', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { openStore } = await import('../src/store.mjs');
  const { importInboundEmail } = await import('../src/leads.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'sylon-inbound-'));
  try {
    const store = await openStore(directory);
    const roster = { members: [], teams: [] };
    const results = [];
    await store.update(next => {
      const lead = parseInboundEmail({ from: '"Pat Client" <pat@example.test>', subject: 'Flat to rent', text: 'Is it available?' });
      results.push(importInboundEmail(next, { externalId: 'resend:one', lead }, roster, new Date()));
      results.push(importInboundEmail(next, { externalId: 'resend:one', lead }, roster, new Date()));
      results.push(importInboundEmail(next, { externalId: 'resend:two', lead: { name: 'Bad Number', phone: 'call me', email: '', type: 'Other', message: 'Hi' } }, roster, new Date()));
    });
    assert.equal(results[1].duplicate, true);
    const leads = store.snapshot().leads;
    assert.equal(leads.length, 2);
    const first = leads.find(row => row.id === results[0].id);
    assert.deepEqual([first.source, first.channel, first.type, first.email, first.reviewReason], ['Email inbox', 'email', 'Tenant', 'pat@example.test', '']);
    assert.match(leads.find(row => row.id === results[2].id).reviewReason, /forwarded enquiry/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
