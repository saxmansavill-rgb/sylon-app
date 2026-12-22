// Marketing permission, the do-not-contact list and the FICA file.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import pg from 'pg';
import '../src/features.mjs';
import { contactFlags, draftBlock, remindersFor } from '../src/feature-registry.mjs';
import { recordChanged, spaceLimit } from '../src/attachments.mjs';
import * as marketing from '../src/marketing.mjs';
import * as fica from '../src/fica.mjs';
import { bulkContacts, mergeContacts, saveContact } from '../src/contacts.mjs';
import { actorFor, can, holdersOf } from '../src/permissions.mjs';
import { openStore } from '../src/store.mjs';
import { addWorkflowEvent, settleWorkflows } from '../src/workflows.mjs';
import { closeDatabases } from '../src/postgres-storage.mjs';
import { readStoredText } from './stored-state.mjs';

const zaDay = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date(Date.now() + offset * 86_400_000));
const pdf = Buffer.from('%PDF-1.4 fictional').toString('base64');
const members = [{ id: 'pat', role: 'principal', name: 'Pat', branchId: 'north' }, { id: 'bea', role: 'branch-manager', name: 'Bea', branchId: 'north' },
  { id: 'sam', role: 'branch-manager', name: 'Sam', branchId: 'south' }, { id: 'tess', role: 'team-leader', name: 'Tess', branchId: 'north' },
  { id: 'amy', role: 'agent', name: 'Amy', branchId: 'north' }, { id: 'ned', role: 'agent', name: 'Ned', branchId: 'north' },
  { id: 'rory', role: 'read-only', name: 'Rory', branchId: 'north' }];
const roster = { members, teams: [{ id: 't', name: 'T', branchId: 'north', memberIds: ['tess', 'amy'] }], branches: [] };
const actor = id => actorFor({ ...roster, agency: true, id, role: members.find(row => row.id === id).role });
const contact = (id, ownerId, extra = {}) => ({ id, name: 'Fictional ' + id, phones: [], emails: [], tags: [], stage: 'New', kind: 'Buyer', ownerId,
  blockedChannels: [], relatedIds: [], customFields: [], source: '', notes: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra });

async function withStore(work) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-people-'));
  try { return await work(await openStore(directory, { demo: false }), directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}
const addToList = (state, values) => marketing.http({ method: 'POST', parts: ['add'], actor: actor('pat'), snapshot: () => state,
  update: async change => change(state, actor('pat')), input: async () => ({ values: values.join('\n') }), reply: () => {} });

test('who may open a FICA file: the agent, managers within reach and read-only members', () => {
  const holders = holdersOf.work({ ownerId: 'amy' });
  assert.deepEqual(members.map(row => row.id).filter(id => can(actor(id), 'fica.view', holders)), ['pat', 'bea', 'tess', 'amy', 'rory']);
  assert.deepEqual(members.map(row => row.id).filter(id => can(actor(id), 'fica.edit', holders)), ['pat', 'bea', 'tess', 'amy']);
  assert.deepEqual(members.map(row => row.id).filter(id => can(actor(id), 'fica.view', holdersOf.work({ ownerId: '' }))), ['pat', 'rory'], 'an unassigned contact is not open to everyone');
  assert.deepEqual(members.map(row => row.id).filter(id => can(actor(id), 'marketing.list')), ['pat']);
});

test('only agency-wide roles may take over an unassigned contact that has a FICA file', () => {
  const state = () => ({ contacts: [contact('open', ''), contact('mine', 'amy'), contact('empty', '')], conversations: [], ficaFiles: [{ id: 'open', items: [] }], attachments: [] });
  const attempts = [
    (rows, who) => bulkContacts(rows, { ids: ['open'], action: 'owner', value: who.id }, who),
    (rows, who) => saveContact(rows, 'open', { ownerId: who.id }, who, () => true),
    (rows, who) => mergeContacts(rows, { primaryId: 'mine', duplicateId: 'open', primaryVersion: 1, duplicateVersion: 1 }, who, () => 1),
    (rows, who) => mergeContacts(rows, { primaryId: 'open', duplicateId: 'mine', primaryVersion: 1, duplicateVersion: 1 }, who, () => 1)
  ];
  for (const attempt of attempts) {
    const rows = state();
    assert.throws(() => attempt(rows, actor('bea')), { status: 403, message: /has a FICA file/ });
    assert.deepEqual([rows.contacts[0].ownerId, rows.contacts[0].archivedAt], ['', undefined]);
    attempt(state(), actor('pat'));
  }
  // Without a file, and for edits that leave it unassigned, nothing changes.
  const rows = state();
  bulkContacts(rows, { ids: ['empty'], action: 'owner', value: 'bea' }, actor('bea'));
  saveContact(rows, 'open', { notes: 'Called' }, actor('bea'), () => true);
});

test('phone numbers and addresses match however they are written', () => {
  for (const written of ['0821234567', '082 123 4567', '+27 82 123 4567', '27 82 123 4567', '0027821234567', '821234567', "'+27821234567"]) {
    assert.equal(marketing.listValue(written), '+27821234567', written);
  }
  assert.equal(marketing.listValue(' Name@Example.TEST '), 'name@example.test');
  for (const written of ['', 'n/a', '2.7821E+10', '12', 'name@']) assert.equal(marketing.listValue(written), '', written);
  assert.equal(marketing.nextMonth('2026-01-31'), '2026-02-28');
  assert.equal(marketing.nextMonth('2026-12-15'), '2027-01-15');
  assert.equal(fica.keepUntil('2028-02-29'), '2033-02-28');
  assert.equal(fica.keepUntil(''), '');
});

test('any CSV with a phone or email column is read, and unreadable rows are counted', async () => {
  const semicolon = await marketing.readList('﻿Name;Cell Number;E-mail\r\n"Doe; J";082 123 4567;\r\nx;;nobody\r\ny;+27831112222|0844445555;a@b.co\r\n');
  assert.deepEqual([semicolon.count, semicolon.unreadable], [3, 1]);
  assert.deepEqual(semicolon.rows, [['+27821234567'], ['+27831112222', '+27844445555', 'a@b.co']]);
  assert.deepEqual((await marketing.readList('0821234567\n0831112222\n')).rows.length, 2, 'a bare list needs no heading');
  assert.equal((await marketing.readList('id,phone\n8001015009087,0821234567\n')).rows[0].length, 1, 'only the phone column is read');
  await assert.rejects(marketing.readList('name,town\nA,B\n'), /No phone or email column/);
  await assert.rejects(marketing.readList('phone\n' + 'x'.repeat(marketing.maxImportBytes)), /up to 5 MB/);
});

test('a 5 MB file of hostile cells is read in moments', { timeout: 60000 }, async () => {
  const fill = (heading, row) => heading + row.repeat(Math.floor((marketing.maxImportBytes - heading.length) / row.length));
  const quotes = 'a' + '"'.repeat(75_000) + 'a';
  assert.equal(marketing.listValue('a' + '"'.repeat(1000) + 'a'), '');
  assert.equal(marketing.listValue('a'.repeat(250) + '@b.co'), '');
  const files = {
    quotes: fill('phone\n0821234567\n', quotes + '\n'),
    'no heading': fill('@'.repeat(20_000) + ',' + quotes + ',0821234567\n', quotes + '\n'),
    separators: fill('phone\n0821234567\n', ';'.repeat(100_000) + '\n'),
    'many columns': fill('phone,'.repeat(100_000) + 'phone\n', '0821234567\n')
  };
  for (const [kind, csv] of Object.entries(files)) {
    const started = Date.now();
    await marketing.readList(csv);
    assert.ok(Date.now() - started < 2000, kind + ' took ' + (Date.now() - started) + ' ms');
  }
});

test('a list of tens of thousands is read in turns, stored compactly and matched quickly', { timeout: 60000 }, async () => {
  await withStore(async store => {
    const csv = 'phone\n' + Array.from({ length: 60000 }, (_, index) => '08' + String(10000000 + index)).join('\n');
    let turns = 0;
    const timer = setInterval(() => turns++, 1);
    const read = await marketing.readList(csv);
    clearInterval(timer);
    assert.equal(read.rows.length, 60000);
    assert.ok(turns > 2, 'other work ran while the file was read');
    let started = Date.now();
    await marketing.http({ method: 'POST', parts: ['import'], actor: actor('pat'), snapshot: () => store.snapshot(),
      update: change => store.update(state => change(state, actor('pat'))), input: async () => ({ name: 'big.csv', csv }), reply: () => {} });
    assert.ok(Date.now() - started < 20000);
    const rows = store.snapshot().doNotContact;
    assert.ok(rows.length <= 256, 'a row holds many numbers: ' + rows.length);
    assert.equal(rows.reduce((total, row) => total + row.phones, 0), 60000);
    started = Date.now();
    await store.update(state => { state.contacts = [contact('c', 'amy', { phones: ['+27810000007'] })]; });
    for (let index = 0; index < 1000; index++) assert.equal(marketing.isListed(store.snapshot(), '+27810059999'), true);
    assert.equal(marketing.isListed(store.snapshot(), '+27810060000'), false);
    assert.deepEqual(contactFlags(store.snapshot(), 'c').map(row => row.label), ['Do not contact']);
    assert.ok(Date.now() - started < 2000);
  });
});

test('the list stops automated drafts, never an answer to a new enquiry, and permission shows before a message', async () => {
  await withStore(async store => {
    await store.update(async state => {
      state.contacts = [contact('quiet', 'amy', { emails: ['quiet@example.test'] }), contact('fine', 'amy', { emails: ['fine@example.test'] }), contact('said-no', 'amy')];
      await addToList(state, ['QUIET@example.test']);
      marketing.savePermission(state, actor('amy'), 'fine', { status: 'agreed', how: 'whatsapp' });
      marketing.savePermission(state, actor('amy'), 'said-no', { status: 'declined' });
    });
    const state = store.snapshot();
    assert.deepEqual(['quiet', 'fine', 'said-no'].map(id => contactFlags(state, id).map(row => row.label)), [['Do not contact'], [], ['No marketing permission']]);
    assert.equal(draftBlock(state, { contactId: 'quiet', immediate: false }), 'Contact is on the do-not-contact list');
    assert.equal(draftBlock(state, { contactId: 'quiet', immediate: true }), '');
    assert.equal(draftBlock(state, { contactId: 'said-no', immediate: false }), '', 'only the list stops a draft');
    await store.update(next => {
      next.workflows = [{ id: 'w', paused: false, published: { version: 1, at: '2026-01-01', config: { name: 'Draft', trigger: 'contact-updated',
        conditions: { source: '', tag: '', stage: '' }, stopOnReply: true, steps: [{ kind: 'draft', delay: 0, text: 'Hello', channel: 'Email' }] } } }];
      for (const id of ['quiet', 'fine']) addWorkflowEvent(next, { trigger: 'contact-updated', contactId: id, ownerId: 'amy', at: '2026-02-01T00:00:00.000Z' });
      settleWorkflows(next, roster);
    });
    assert.deepEqual(Object.fromEntries(store.snapshot().workflowRuns.map(run => [run.contactId, run.history[0].status])), { quiet: 'skipped', fine: 'draft' });
  });
});

test('a delayed step of a new-enquiry workflow is not drafted to someone on the list', async () => {
  await withStore(async store => {
    const config = { name: 'Enquiry', trigger: 'lead-arrived', conditions: { source: '', tag: '', stage: '' }, stopOnReply: false,
      steps: [{ kind: 'draft', delay: 0, text: 'Thank you', channel: 'Email' }, { kind: 'draft', delay: 14 * 24 * 60, text: 'Still looking?', channel: 'Email' }] };
    await store.update(async state => {
      state.contacts = [contact('quiet', 'amy', { emails: ['quiet@example.test'] })];
      await addToList(state, ['quiet@example.test']);
      state.workflows = [{ id: 'w', paused: false, published: { version: 1, at: '2026-01-01', config } }];
      addWorkflowEvent(state, { trigger: 'lead-arrived', contactId: 'quiet', ownerId: 'amy', at: '2026-02-01T00:00:00.000Z' });
      settleWorkflows(state, roster, new Date('2026-02-01T00:00:00Z'));
    });
    await store.update(state => { settleWorkflows(state, roster, new Date('2026-02-16T00:00:00Z')); });
    assert.deepEqual(store.snapshot().workflowRuns[0].history.map(row => row.status), ['draft', 'skipped']);
  });
});

test('permission keeps its history, and merged contacts keep the latest answer', async () => {
  await withStore(async store => {
    await store.update(state => {
      state.contacts = [contact('kept', 'amy'), contact('dup', 'amy')];
      marketing.savePermission(state, actor('amy'), 'kept', { status: 'agreed', how: 'form', date: '2026-01-05', note: 'at the show day' });
      marketing.savePermission(state, actor('amy'), 'kept', { status: 'agreed', how: 'form', date: '2026-01-05', note: 'at the show day' });
    });
    assert.equal(store.snapshot().marketingPermissions[0].history.length, 1, 'saving the same answer adds nothing');
    await new Promise(resolve => setTimeout(resolve, 5));
    await store.update(state => {
      marketing.savePermission(state, actor('pat'), 'dup', { status: 'declined', how: 'phone' });
      recordChanged(state, { recordType: 'contact', recordId: 'dup', reason: 'merge', into: 'kept', actor: actor('pat') });
    });
    const [row, ...others] = store.snapshot().marketingPermissions;
    assert.deepEqual([others.length, row.id, row.status, row.date, row.history.map(entry => entry.status)], [0, 'kept', 'declined', zaDay(), ['agreed', 'declined']]);
    await store.update(state => {
      for (const bad of [{ status: 'yes' }, { status: 'agreed', how: 'post' }, { status: 'agreed', date: '2999-01-01' }]) {
        assert.throws(() => marketing.savePermission(state, actor('amy'), 'kept', bad), { status: 400 });
      }
    });
  });
});

test('the registry reminder is off until the first check, monthly after it, and only for managers', async () => {
  await withStore(async store => {
    const rows = id => remindersFor(store.snapshot(), actor(id), '2026-03-01').filter(row => row.page === 'do-not-contact');
    assert.equal(rows('pat').length, 0);
    await store.update(state => { state.featureSettings.marketing = { lastCheck: '2026-02-20' }; });
    assert.deepEqual(rows('pat').map(row => [row.due, row.recordType]), [['2026-03-20', 'agency']]);
    assert.deepEqual([rows('bea').length, rows('amy').length, rows('rory').length], [0, 0, 0]);
    await store.update(state => { state.featureSettings.marketing = { lastCheck: '2026-02-20', remind: false }; });
    assert.equal(rows('pat').length, 0);
    await store.update(state => { state.featureSettings.marketing = { remind: true, since: '2026-03-01' }; });
    assert.equal(rows('pat')[0].due, '2026-03-01');
  });
});

test('a 2.5 workspace opens unchanged, with the new lists empty', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-people-old-'));
  try {
    const old = { listings: [], conversations: [], whatsappThreads: [], contacts: [contact('old', 'local', { phones: ['+27821234567'], notes: 'kept' })] };
    await writeFile(join(directory, 'workspace.json'), JSON.stringify(old));
    const state = (await openStore(directory, { demo: false })).snapshot();
    for (const key of ['marketingPermissions', 'doNotContact', 'doNotContactLog', 'ficaFiles', 'ficaAudit']) assert.deepEqual(state[key], [], key);
    assert.deepEqual(JSON.parse(JSON.stringify(state.contacts)), old.contacts);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

// ---- Through the server, with people who reach different contacts. ----

async function agencyServer(env) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-people-'));
  const operator = randomUUID() + randomUUID();
  const server = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory, OPENAI_API_KEY: '',
    SYLON_PILOT_WHATSAPP_FILE: '', SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const address = await Promise.race([
    once(createInterface({ input: server.stdout }), 'line').then(([line]) => line.split(' · ')[1]),
    once(server, 'exit').then(([code]) => { throw new Error('Server exited before startup: ' + code); })
  ]);
  const call = (path, method = 'GET', body, who) => fetch(address + '/api/' + path, { method,
    headers: { ...who?.headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const api = async (path, method, body, who, code = 200) => {
    const response = await call(path, method, body, who);
    assert.equal(response.status, code, (method ?? 'GET') + ' ' + path + ' as ' + (who?.name ?? 'operator') + ': ' + await response.clone().text());
    return response.json();
  };
  const accept = async (token, name) => {
    const response = await call('session/accept-invite', 'POST', { name, token, password: 'Fictional fixture password' });
    assert.equal(response.status, 200, await response.clone().text());
    const { account, workspace } = await response.json();
    return { id: account.id, name, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': workspace.id } };
  };
  const pat = await accept((await api('pilot/invites', 'POST', { email: 'pat@example.test' }, { headers: { Authorization: 'Bearer ' + operator } }, 201)).token, 'Fictional Pat');
  await api('agency', 'POST', { action: 'create', name: 'Fictional People Realty' }, pat, 201);
  pat.headers['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { headers: { Cookie: pat.headers.Cookie } })).workspace.id;
  const branchId = (await api('agency', 'GET', undefined, pat)).agency.branches[0].id;
  const join_ = async (name, role) => accept((await api('agency/invites', 'POST', { email: name.toLowerCase() + '@example.test', role, branchId }, pat, 201)).token, name);
  return { directory, call, api, pat, bea: await join_('Bea', 'branch-manager'), amy: await join_('Amy', 'agent'), ned: await join_('Ned', 'agent'), rory: await join_('Rory', 'read-only'),
    async stop() { const stopped = once(server, 'exit'); server.kill(); await stopped; await rm(directory, { recursive: true, force: true }); } };
}

async function throughServer(env, stored) {
  const fixture = await agencyServer(env);
  const { api, call, pat, bea, amy, ned, rory } = fixture;
  // Words that only the FICA file holds. None may show up anywhere else.
  const secrets = ['SECRET-FICA-NOTE', 'SECRET-RISK-REASON', 'SECRET-PASSPORT-SCAN', 'SECRET-HISTORY'];
  const clean = (text, where) => { for (const secret of secrets) assert.ok(!text.includes(secret), where + ' holds ' + secret); };
  try {
    const person = await api('people', 'POST', { name: 'Fictional Amy Buyer', phones: ['082 555 0101'], emails: ['buyer@example.test'] }, amy, 201);
    const path = 'features/fica/contact/' + person.id;
    let file = await api(path, 'GET', undefined, amy);
    assert.deepEqual([file.status, file.type, file.items.map(row => row.id), file.canEdit], ['not-started', 'person', ['identity', 'address', 'funds', 'sanctions'], true]);
    assert.match(file.disclaimer, /record of what the agency checked/);
    assert.deepEqual(file.opened, [], 'looking at a contact with no file records nothing');

    const scan = (await api('attachments/contact/' + person.id, 'POST', { purpose: 'fica', name: 'SECRET-PASSPORT-SCAN.pdf', content: pdf }, amy, 201)).attachment;
    file = await api(path + '/item', 'PUT', { itemId: 'identity', done: true, note: 'SECRET-HISTORY', addFile: scan.id }, amy);
    file = await api(path + '/item', 'PUT', { itemId: 'identity', note: 'SECRET-FICA-NOTE' }, amy);
    assert.deepEqual([file.status, file.items[0].done, file.items[0].date, file.items[0].byName, file.items[0].files.map(row => row.id)],
      ['in-progress', true, zaDay(), 'Amy', [scan.id]]);
    await api(path, 'PUT', { risk: 'Low', riskReason: 'SECRET-RISK-REASON' }, amy);
    file = await api(path + '/check', 'POST', {}, amy);
    assert.deepEqual([file.status, file.checked.byName, file.checked.outstanding], ['checked', 'Amy', 3]);
    assert.match(file.history[0].text, /with 3 items not done/);
    const historyLength = file.history.length;
    assert.equal((await api(path + '/item', 'PUT', { itemId: 'identity', note: 'SECRET-FICA-NOTE' }, amy)).status, 'checked', 'saving the same thing changes nothing');
    file = await api(path + '/item', 'PUT', { itemId: 'address', done: true }, amy);
    assert.deepEqual([file.status, file.checked, file.history.length], ['in-progress', null, historyLength + 2]);
    assert.ok(file.history.some(row => row.text === 'Reopened after being checked' && row.was.checkedBy === 'Amy'));
    await api(path + '/check', 'POST', {}, amy);
    file = await api(path, 'PUT', { ended: '2026-03-15' }, amy);
    assert.deepEqual([file.status, file.keepUntil], ['checked', '2031-03-15'], 'an end date does not reopen');
    await api(path + '/item', 'PUT', { itemId: 'identity', date: '2999-01-01' }, amy, 400);
    await api(path + '/item', 'PUT', { itemId: 'identity', addFile: randomUUID() }, amy, 404);
    await api(path + '/item', 'PUT', { itemId: 'nothing', done: true }, amy, 404);

    // Managers within reach and read-only members open it; another agent can see the contact and nothing of the file.
    assert.equal((await api(path, 'GET', undefined, bea)).status, 'checked');
    assert.equal((await api(path, 'GET', undefined, pat)).canEdit, true);
    const seen = await api(path, 'GET', undefined, rory);
    assert.equal(seen.canEdit, false);
    assert.deepEqual(seen.opened.slice(0, 3).map(row => row.byName), ['Rory', 'Fictional Pat', 'Bea'], 'opening is recorded');
    await api(path, 'PUT', { risk: 'High' }, rory, 403);
    await api(path + '/check', 'POST', {}, rory, 403);
    await api(path + '/item', 'PUT', { itemId: 'identity', done: false }, rory, 403);
    assert.ok((await api('people/' + person.id, 'GET', undefined, ned)).contact);
    const denied = [[path], [path, 'PUT', { risk: 'High' }], [path + '/item', 'PUT', { itemId: 'identity', done: false }], [path + '/check', 'POST', {}],
      [path + '/uncheck', 'POST', {}], ['features/fica/pack?contact=' + person.id], ['attachments/contact/' + person.id + '?purpose=fica'],
      ['attachments/' + scan.id], ['attachments/' + scan.id, 'DELETE'], ['attachments/contact/' + person.id, 'POST', { purpose: 'fica', name: 'a.pdf', content: pdf }]];
    for (const [route, method, body] of denied) {
      const response = await call(route, method, body, ned);
      assert.equal(response.status, 403, route);
      clean(await response.text(), 'the refusal for ' + route);
    }
    await api('features/fica/index.csv', 'GET', undefined, ned, 403);
    await api('features/fica/index.csv', 'GET', undefined, amy, 403);
    await api('features/fica/checklist', 'GET', undefined, amy, 403);
    assert.deepEqual((await api('features/fica/files', 'GET', undefined, ned)).rows, []);
    assert.deepEqual((await api('features/fica/pack', 'GET', undefined, ned)).files, []);
    assert.equal((await api('features/fica/files', 'GET', undefined, amy)).rows.length, 1);

    // The pack and the index, for those who may.
    const pack = await api('features/fica/pack?contact=' + person.id, 'GET', undefined, amy);
    assert.deepEqual([pack.files.length, pack.files[0].items[0].files[0].name], [1, 'SECRET-PASSPORT-SCAN.pdf']);
    assert.equal((await api('features/fica/pack?from=' + zaDay() + '&to=' + zaDay(), 'GET', undefined, rory)).files.length, 1);
    assert.equal((await api('features/fica/pack?from=2001-01-01&to=2001-02-01', 'GET', undefined, pat)).files.length, 0);
    await api('features/fica/pack?from=nonsense', 'GET', undefined, pat, 400);
    const index = await call('features/fica/index.csv', 'GET', undefined, bea);
    assert.equal(index.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.match(await index.text(), /"Fictional Amy Buyer","Person","Amy","Checked",/);

    // The checklist is the agency's to edit; a checked file keeps the one it was checked against.
    const next = { person: ['Identity document', 'Proof of address', 'PEP screening'], entity: ['Beneficial owners'] };
    await api('features/fica/checklist', 'PUT', next, amy, 403);
    const saved = await api('features/fica/checklist', 'PUT', next, pat);
    assert.equal(saved.person[0].id, 'identity');
    assert.equal((await api(path, 'GET', undefined, amy)).items.length, 4);
    file = await api(path + '/uncheck', 'POST', {}, amy);
    assert.deepEqual(file.items.map(row => row.label), ['Identity document', 'Proof of address', 'PEP screening']);

    // A file removed after checking shows as not checked.
    await api(path + '/check', 'POST', {}, amy);
    const other = (await api('attachments/contact/' + person.id, 'POST', { purpose: 'fica', name: 'second.pdf', content: pdf }, amy, 201)).attachment;
    await api('attachments/' + scan.id, 'DELETE', undefined, amy);
    file = await api(path, 'GET', undefined, amy);
    assert.deepEqual([file.status, file.fileRemoved, file.otherFiles.map(row => row.id)], ['in-progress', true, [other.id]]);

    // Nothing from the file anywhere else: activity, export, contact lists and search, the profile, reminders,
    // flags, the workspace the page starts from, and the assistant.
    const workspaceId = pat.headers['X-Sylon-Workspace'];
    for (const [route, who] of [['workspaces/' + workspaceId + '/export', pat], ['activity', pat], ['activity.csv', pat], ['people?q=SECRET', ned],
      ['people.csv', pat], ['people/' + person.id, ned], ['people/' + person.id, amy], ['reminders', pat], ['contact-flags?ids=' + person.id, ned],
      ['workspace', ned], ['workspace', pat], ['features/marketing/contact/' + person.id, ned], ['contact-options?q=SECRET', ned]]) {
      const response = await call(route, 'GET', undefined, who);
      assert.equal(response.status, 200, route);
      const text = await response.text();
      clean(text, route);
      assert.ok(!text.includes('ficaFiles') && !text.includes('ficaAudit'), route);
    }
    const context = await api('assistant/local-context', 'POST', { question: 'What FICA notes and risk reason does Fictional Amy Buyer have?' }, ned);
    clean(JSON.stringify(context), 'the assistant context');
    if (stored) {
      const state = JSON.parse(await stored(fixture));
      assert.equal(state.ficaFiles.length, 1);
      clean(JSON.stringify([state.activity, state.notifications, state.crmAudit]), 'activity, notifications and the contact audit');
    }

    // Marketing permission and the list, through the server.
    const marketingPath = 'features/marketing/contact/' + person.id;
    assert.equal((await api(marketingPath, 'PUT', { status: 'agreed', how: 'in-person', note: 'at the show day' }, amy)).status, 'agreed');
    await api(marketingPath, 'PUT', { status: 'declined' }, ned, 403);
    await api(marketingPath, 'PUT', { status: 'declined' }, rory, 403);
    assert.equal((await api(marketingPath, 'GET', undefined, ned)).canEdit, false);
    for (const who of [amy, bea, rory]) {
      await api('features/marketing/list', 'GET', undefined, who, 403);
      await api('features/marketing/registry-export', 'GET', undefined, who, 403);
    }
    await api('features/marketing/add', 'POST', { values: '0825550101' }, amy, 403);
    await api(marketingPath + '/block', 'POST', {}, amy, 403);

    const csv = 'mobile,status\n+27 82 555 0101,blocked\n0839990000,blocked\nnot a number,blocked\n';
    const result = await api('features/marketing/import', 'POST', { name: 'registry.csv', csv }, pat);
    assert.deepEqual([result.rows, result.matched, result.added, result.already, result.unreadable, result.phones], [3, 1, 2, 0, 1, 2]);
    const again = await api('features/marketing/import', 'POST', { name: 'registry.csv', csv }, pat);
    assert.deepEqual([again.added, again.already, again.phones], [0, 2, 2]);
    assert.ok(!JSON.stringify(again).includes('825550101') && !JSON.stringify(again).includes('839990000'), 'the list is never sent to the page');
    const tooBig = await call('features/marketing/import', 'POST', { csv: 'phone\n' + '1'.repeat(5 * 1024 * 1024) }, pat);
    assert.equal(tooBig.status, 413);
    assert.match((await tooBig.json()).error, /up to 5 MB/);
    assert.equal((await api('features/marketing/check', 'POST', { value: '27 82 555 0101' }, pat)).listed, true);
    assert.deepEqual((await api(marketingPath, 'GET', undefined, ned)).listed, ['+27825550101']);
    assert.deepEqual((await api('contact-flags?ids=' + person.id, 'GET', undefined, ned)).flags[person.id].map(row => row.label), ['Do not contact']);
    assert.equal((await api('features/marketing/remove', 'POST', { values: '082 555 0101' }, pat)).changed, 1);
    assert.equal((await api(marketingPath + '/block', 'POST', {}, pat)).listed.length, 2);
    assert.equal((await api(marketingPath + '/unblock', 'POST', {}, pat)).listed.length, 0);

    const registry = await (await call('features/marketing/registry-export', 'GET', undefined, pat)).text();
    assert.equal(registry, '"phone","email"\r\n"27825550101",""\r\n"","buyer@example.test"\r\n');
    const checked = await api('features/marketing/registry', 'PUT', { lastCheck: zaDay() }, pat);
    assert.deepEqual([checked.lastCheck, checked.remind, checked.due], [zaDay(), true, marketing.nextMonth(zaDay())]);

    // Merging moves the file and the permission to the contact that is kept.
    const duplicate = await api('people', 'POST', { name: 'Fictional Duplicate' }, pat, 201);
    const version = async id => (await api('people/' + id, 'GET', undefined, pat)).version;
    await api('people/merge', 'POST', { primaryId: duplicate.id, duplicateId: person.id, primaryVersion: await version(duplicate.id), duplicateVersion: await version(person.id) }, pat);
    const moved = await api('features/fica/contact/' + duplicate.id, 'GET', undefined, pat);
    assert.equal(moved.items[0].note, 'SECRET-FICA-NOTE');
    assert.equal((await api('features/marketing/contact/' + duplicate.id, 'GET', undefined, pat)).status, 'agreed');
    // The kept contact is Pat's, so the earlier agent no longer opens it.
    await api('features/fica/contact/' + duplicate.id, 'GET', undefined, amy, 403);
  } finally { await fixture.stop(); }
}

test('FICA files stay private and the do-not-contact list works through the server', { timeout: 180000 }, async () => {
  // In file and SQLite mode the saved workspace itself is read back too.
  await throughServer({}, ({ directory, pat }) => readStoredText(join(directory, 'pilot', 'workspaces', pat.headers['X-Sylon-Workspace']), 'workspace'));
});

test('attached files have a total for each hosted agency, with a warning to managers at 80%', { timeout: 180000 }, async () => {
  assert.deepEqual([spaceLimit({ SYLON_MODE: 'pilot' }), spaceLimit({ SYLON_MODE: 'desktop' }), spaceLimit({})], [300 * 1024 * 1024, 0, 0]);
  const agency = await agencyServer({ SYLON_AGENCY_FILE_SPACE_MB: '1' });
  const { api, pat, amy } = agency;
  try {
    const { id } = await api('people', 'POST', { name: 'Fictional Buyer' }, amy, 201);
    const upload = (kilobytes, who, code) => api('attachments/contact/' + id, 'POST', { purpose: 'fica', name: 'scan.pdf',
      content: Buffer.concat([Buffer.from('%PDF-1.4 '), Buffer.alloc(kilobytes * 1024)]).toString('base64') }, who, code);
    const list = who => api('attachments/contact/' + id + '?purpose=fica', 'GET', undefined, who);
    assert.equal((await upload(600, amy, 201)).warning, '');
    await upload(300, amy, 201);
    assert.match((await list(pat)).warning, /^File space is 87% full/);
    assert.equal((await list(amy)).warning, '', 'only those who manage the agency are warned');
    const nearly = (await api('reminders', 'GET', undefined, pat)).rows.filter(row => row.title === 'File space is nearly full');
    assert.equal(nearly.length, 1);
    assert.ok(!(await api('reminders', 'GET', undefined, amy)).rows.some(row => row.title === 'File space is nearly full'));
    assert.match((await upload(200, amy, 409)).error, /file space is full \(1 MB\)\. Remove files/);
  } finally { await agency.stop(); }
});

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
test('the same on PostgreSQL', { skip: !databaseURL, timeout: 300000 }, async () => {
  const namespace = 'people_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const pool = new pg.Pool({ connectionString: databaseURL });
  try {
    await throughServer({ DATABASE_URL: databaseURL, SYLON_DATABASE_NAMESPACE: namespace, SYLON_DATABASE_LOCAL_TEST: '1' });
  } finally {
    for (const table of ['state', 'store_meta', 'records', 'blobs']) await pool.query(`DELETE FROM sylon_private.${table} WHERE namespace=$1`, [namespace]);
    await pool.end();
    await closeDatabases();
  }
});
