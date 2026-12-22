import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import pg from 'pg';
import './example-feature-preload.mjs';
import { readAttachment, recordChanged } from '../src/attachments.mjs';
import { collectReminders, dismissReminder, registerFeature, remindersFor } from '../src/feature-registry.mjs';
import { createNotifier, saveNotificationSettings } from '../src/notifications.mjs';
import { actorFor } from '../src/permissions.mjs';
import { openStore } from '../src/store.mjs';
import { addWorkflowEvent, settleWorkflows } from '../src/workflows.mjs';
import { closeDatabases } from '../src/postgres-storage.mjs';

const pdf = Buffer.from('%PDF-1.4 fictional').toString('base64');
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString('base64');
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64');
const zaDay = offset => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date(Date.now() + offset * 86_400_000));

test('the file type comes from the bytes and the size is limited to 5 MB', () => {
  assert.deepEqual([pdf, png, jpeg].map(content => readAttachment(content).type), ['application/pdf', 'image/png', 'image/jpeg']);
  const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024 - 5)]);
  assert.equal(readAttachment(big.toString('base64')).bytes.length, 5 * 1024 * 1024);
  for (const content of [Buffer.from('GIF89a fictional').toString('base64'), Buffer.from('<html>').toString('base64'), '', 'not base64!',
    Buffer.concat([big, Buffer.from('x')]).toString('base64')]) assert.throws(() => readAttachment(content), { status: 400 });
});

test('a feature cannot reuse a name, an attachment purpose or an action', () => {
  assert.throws(() => registerFeature({ name: 'example' }), /Two features/);
  assert.throws(() => registerFeature({ name: 'other', attachments: { 'example-file': {} } }), /purpose/);
  assert.throws(() => registerFeature({ name: 'other', permissions: { 'deal.view': 'agency agency agency agency agency agency' } }), /already defined/);
});

const members = [{ id: 'pat', role: 'principal', branchId: 'north' }, { id: 'bea', role: 'branch-manager', branchId: 'north' },
  { id: 'amy', role: 'agent', branchId: 'north' }, { id: 'ned', role: 'agent', branchId: 'north' }];
const roster = { members, teams: [], branches: [{ id: 'north', name: 'North' }] };
const actor = id => actorFor({ ...roster, agency: true, id, role: members.find(row => row.id === id).role });
const contact = (id, ownerId, extra = {}) => ({ id, name: 'Fictional ' + id, phones: [], emails: ['x@example.test'], tags: [], stage: 'New', kind: 'Buyer', ownerId,
  blockedChannels: [], relatedIds: [], customFields: [], source: '', notes: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra });
const dated = (id, ownerId, due, extra = {}) => ({ id, recordType: 'contact', recordId: 'c-' + ownerId, title: 'Date ' + id, ownerId, due, ...extra });

async function store() {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-features-'));
  return { directory, store: await openStore(directory, { demo: false }), remove: () => rm(directory, { recursive: true, force: true }) };
}

test('reminders follow reach, sort by date and stay hidden for the chosen number of days', async () => {
  const fixture = await store();
  try {
    assert.deepEqual(fixture.store.snapshot().exampleDates, [], 'normalize adds the empty collection');
    const state = { ...fixture.store.snapshot(), contacts: [contact('c-amy', 'amy'), contact('c-ned', 'ned'), contact('c-gone', 'amy', { archivedAt: '2026-01-02' })],
      exampleDates: [dated('later', 'amy', '2026-03-10'), dated('over', 'amy', '2026-02-20'), dated('theirs', 'ned', '2026-03-05'),
        dated('far', 'amy', '2026-06-01'), dated('archived', 'amy', '2026-03-02', { recordId: 'c-gone' })] };
    const titles = id => remindersFor(state, actor(id), '2026-03-01').map(row => row.title);
    assert.deepEqual(titles('amy'), ['Date over', 'Date later']);
    assert.deepEqual(titles('ned'), ['Date theirs']);
    assert.deepEqual(titles('bea'), ['Date over', 'Date theirs', 'Date later']);
    assert.equal(dismissReminder(state, actor('amy'), { key: 'example:over', days: 7 }, '2026-03-01'), true);
    assert.deepEqual(titles('amy'), ['Date later']);
    assert.equal(titles('bea').length, 3, 'hidden only from the person who hid it');
    assert.equal(remindersFor(state, actor('amy'), '2026-03-08').length, 2, 'back once the days have passed');
    state.exampleDates = state.exampleDates.map(row => row.id === 'over' ? { ...row, due: '2026-02-25' } : row);
    assert.equal(titles('amy').length, 2, 'a changed date shows again');
    assert.equal(dismissReminder(state, actor('amy'), { key: 'example:over', days: 400 }, '2026-03-01'), false);
    assert.equal(collectReminders(state, '2026-03-01', {}).length, 5);
  } finally { await fixture.remove(); }
});

test('one "Dates and reminders" digest per person per day, never repeated after a restart', async () => {
  const fixture = await store();
  let time = new Date('2026-03-01T09:00:00+02:00');
  const open = data => {
    const notifier = createNotifier({ roster: () => roster, now: () => time });
    notifier.attach('w', data);
    return notifier;
  };
  const sent = data => data.snapshot().notifications.filter(row => row.type === 'reminders').map(row => row.memberId + ' ' + row.at.slice(0, 10)).sort();
  try {
    await fixture.store.update(state => {
      state.contacts = [contact('c-amy', 'amy'), contact('c-ned', 'ned')];
      state.exampleDates = [dated('a', 'amy', '2026-03-03', { leadDays: [7, 2] }), dated('b', 'amy', '2026-03-05'),
        dated('n', 'ned', '2026-04-20', { leadDays: [7] }), dated('m', 'ned', '2026-03-02', { notifyManagers: 'member.details' })];
      saveNotificationSettings(state, 'pat', { events: { reminders: false } });
    });
    time = new Date('2026-03-01T07:30:00+02:00');
    await open(fixture.store).scan();
    assert.deepEqual(sent(fixture.store), [], 'nothing before 08:00');
    time = new Date('2026-03-01T09:00:00+02:00');
    const notifier = open(fixture.store);
    await notifier.scan();
    await notifier.scan();
    assert.deepEqual(sent(fixture.store), ['amy 2026-03-01', 'bea 2026-03-01', 'ned 2026-03-01']);
    const amy = fixture.store.snapshot().notifications.find(row => row.memberId === 'amy');
    assert.equal(amy.title, 'Dates and reminders');
    assert.match(amy.body, /^2 dates need your attention\. Date a$/);

    // Restarted server, same day and next day: nothing new has reached a lead day.
    const reopened = await openStore(fixture.directory, { demo: false });
    await open(reopened).scan();
    time = new Date('2026-03-02T09:00:00+02:00');
    await open(reopened).scan();
    // "m" is due on the 2nd: the day itself is its own stage.
    assert.deepEqual(sent(reopened).filter(row => row.endsWith('03-02')), ['bea 2026-03-02', 'ned 2026-03-02']);
    time = new Date('2026-03-03T09:00:00+02:00');
    await open(reopened).scan();
    assert.deepEqual(sent(reopened).filter(row => row.endsWith('03-03')), ['amy 2026-03-03'], 'two days before b, and the day of a; managers only hear rows that ask for them');
    time = new Date('2026-03-04T09:00:00+02:00');
    await open(reopened).scan();
    assert.deepEqual(sent(reopened).filter(row => row.endsWith('03-04')), [], 'overdue rows are not repeated daily');
  } finally { await fixture.remove(); }
});

test('flags stop automated drafts, and a removed record takes its files and rows with it', async () => {
  const fixture = await store();
  try {
    await fixture.store.update(state => {
      state.contacts = [contact('quiet', 'amy', { tags: ['quiet'] }), contact('fine', 'amy')];
      state.workflows = [{ id: 'w', paused: false, published: { version: 1, at: '2026-01-01', config: { name: 'Draft', trigger: 'contact-updated',
        conditions: { source: '', tag: '', stage: '' }, stopOnReply: true, steps: [{ kind: 'draft', delay: 0, text: 'Hello', channel: 'Email' }] } } }];
      for (const id of ['quiet', 'fine']) addWorkflowEvent(state, { trigger: 'contact-updated', contactId: id, ownerId: 'amy', at: '2026-02-01T00:00:00.000Z' });
      settleWorkflows(state, roster);
    });
    const runs = Object.fromEntries(fixture.store.snapshot().workflowRuns.map(run => [run.contactId, run.history[0]]));
    assert.equal(runs.fine.status, 'draft');
    assert.deepEqual([runs.quiet.status, runs.quiet.reason], ['skipped', 'Contact is on the do-not-contact list']);

    await fixture.store.update(state => {
      state.attachments = [{ id: randomUUID(), recordType: 'deal', recordId: 'd', purpose: 'example-file' }];
      state.exampleDates = [{ ...dated('x', 'amy', '2026-03-01'), recordType: 'deal', recordId: 'd' }];
      const kept = recordChanged(state, { recordType: 'deal', recordId: 'd', reason: 'archive', actor: actor('pat') });
      assert.deepEqual([kept, state.attachments.length], [[], 1]);
      const removed = recordChanged(state, { recordType: 'deal', recordId: 'd', reason: 'delete', actor: actor('pat') });
      assert.deepEqual([removed.length, state.attachments.length, state.exampleDates.length], [1, 0, 0]);
      assert.equal(state.attachmentAudit.at(-1).action, 'removed');
    });
  } finally { await fixture.remove(); }
});

// ---- Through the server, with two agents who reach different records. ----

async function launch(directory, env) {
  const server = spawn(process.execPath, ['--import', './test/example-feature-preload.mjs', 'src/server.mjs'],
    { env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory, OPENAI_API_KEY: '', SYLON_PILOT_WHATSAPP_FILE: '', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const output = createInterface({ input: server.stdout });
  const address = await Promise.race([
    once(output, 'line').then(([line]) => line.split(' · ')[1]),
    once(server, 'exit').then(([code]) => { throw new Error('Server exited before startup: ' + code); })
  ]);
  return { address, async stop() { const stopped = once(server, 'exit'); server.kill(); await stopped; } };
}

async function agencyServer(env) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-features-'));
  const operator = randomUUID() + randomUUID();
  const server = await launch(directory, { SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, ...env });
  const call = (path, method = 'GET', body, who, headers = {}) => fetch(server.address + '/api/' + path, { method,
    headers: { ...who?.headers, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const api = async (path, method, body, who, code = 200, headers) => {
    const response = await call(path, method, body, who, headers);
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
  await api('agency', 'POST', { action: 'create', name: 'Fictional Features Realty' }, pat, 201);
  pat.headers['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { headers: { Cookie: pat.headers.Cookie } })).workspace.id;
  const branchId = (await api('agency', 'GET', undefined, pat)).agency.branches[0].id;
  const join_ = async (name, role) => accept((await api('agency/invites', 'POST', { email: name.toLowerCase() + '@example.test', role, branchId }, pat, 201)).token, name);
  return { directory, api, call, pat, amy: await join_('Amy', 'agent'), ned: await join_('Ned', 'agent'), rory: await join_('Rory', 'read-only'),
    address: server.address, async stop() { await server.stop(); await rm(directory, { recursive: true, force: true }); } };
}

test('attachments and feature routes follow each member\'s reach', { timeout: 120000 }, async () => {
  const fixture = await agencyServer({});
  const { api, call, pat, amy, ned, rory } = fixture;
  try {
    const person = await api('people', 'POST', { name: 'Fictional Amy Buyer' }, amy, 201);
    const deal = await api('deals', 'POST', { title: 'Amy deal', contactId: person.id }, amy);
    const onDeal = 'attachments/deal/' + deal.id, onContact = 'attachments/contact/' + person.id;

    const key = { 'Idempotency-Key': 'upload-key-000000000001' };
    const upload = { purpose: 'example-file', name: 'Mandate scan', content: pdf };
    const { attachment } = await api(onDeal, 'POST', upload, amy, 201, key);
    assert.deepEqual([attachment.name, attachment.type, attachment.addedByName], ['Mandate scan.pdf', 'application/pdf', 'Amy']);
    assert.equal((await api(onDeal, 'POST', upload, amy, 200, key)).attachment.id, attachment.id, 'a retried upload is added once');
    await api(onDeal, 'POST', { ...upload, content: Buffer.from('plain text').toString('base64') }, amy, 400);
    await api(onDeal, 'POST', { ...upload, purpose: 'nothing' }, amy, 400);
    await api(onDeal, 'POST', upload, ned, 404);
    await api(onDeal + '?purpose=example-file', 'GET', undefined, ned, 404);
    await api('attachments/' + attachment.id, 'GET', undefined, ned, 404);
    await api('attachments/' + attachment.id, 'DELETE', undefined, ned, 404);
    await api(onDeal, 'POST', upload, rory, 403);
    await api('attachments/' + attachment.id, 'DELETE', undefined, rory, 403);

    const file = await call('attachments/' + attachment.id, 'GET', undefined, rory);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'application/pdf');
    assert.equal(file.headers.get('content-disposition'), "attachment; filename*=UTF-8''Mandate%20scan.pdf");
    assert.equal(file.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'), pdf);
    const listed = await api(onDeal + '?purpose=example-file', 'GET', undefined, amy);
    assert.deepEqual(listed.history.map(row => row.action + ' ' + row.byName), ['opened Rory', 'added Amy']);

    // Every member sees the contact; only those the purpose allows see its files.
    const secret = (await api(onContact, 'POST', { purpose: 'example-private', name: 'ID.png', content: png }, amy, 201)).attachment;
    await api(onContact + '?purpose=example-private', 'GET', undefined, ned, 403);
    await api('attachments/' + secret.id, 'GET', undefined, ned, 403);
    assert.equal((await api(onContact + '?purpose=example-private', 'GET', undefined, pat)).items.length, 1);
    const own = 'attachments/member/' + amy.id;
    await api(own, 'POST', { purpose: 'example-file', name: 'certificate.jpg', content: jpeg }, amy, 201);
    await api(own + '?purpose=example-file', 'GET', undefined, ned, 403);

    // Feature routes, reminders and dismissal.
    const due = zaDay(3);
    await api('features/example/dates', 'POST', { id: 'one', recordType: 'deal', recordId: deal.id, due, title: 'Bond approval' }, amy, 201);
    await api('features/example/dates', 'POST', { id: 'two', recordType: 'deal', recordId: deal.id, due, title: 'x' }, ned, 404);
    await api('features/example/dates', 'POST', {}, rory, 403);
    await api('features/unknown/dates', 'GET', undefined, amy, 404);
    assert.equal((await call('features/example/export', 'GET', undefined, amy)).headers.get('content-type'), 'text/csv; charset=utf-8');
    const reminders = await api('reminders', 'GET', undefined, amy);
    assert.deepEqual([reminders.enabled, reminders.rows.map(row => [row.title, row.recordName, row.days])], [true, [['Bond approval', 'Amy deal', 3]]]);
    assert.equal((await api('reminders', 'GET', undefined, ned)).rows.length, 0);
    assert.equal((await api('reminders', 'GET', undefined, pat)).rows.length, 1);
    assert.equal((await api('workspace', 'GET', undefined, amy)).reminderCount, 1);
    assert.deepEqual((await api('deals', 'GET', undefined, amy)).rows[0].cardLines, ['Next: Bond approval']);
    await api('reminders', 'POST', { key: 'example:one', days: 7 }, amy);
    assert.equal((await api('workspace', 'GET', undefined, amy)).reminderCount, 0);
    await api('reminders', 'POST', { key: 'example:one', days: 7 }, rory);
    await api('reminders', 'POST', { key: 'nope', days: 7 }, amy, 400);
    assert.ok((await api('notifications/settings', 'GET', undefined, amy)).types.some(row => row.id === 'exampleDrop'));

    // Merging moves the files and feature rows; export lists files that are not sensitive, without their bytes.
    const quiet = await api('people', 'POST', { name: 'Fictional Duplicate', tags: ['quiet'] }, pat, 201);
    assert.deepEqual((await api('contact-flags?ids=' + quiet.id, 'GET', undefined, amy)).flags[quiet.id].filter(row => row.id === 'do-not-contact'), [{ id: 'do-not-contact', label: 'Do not contact' }]);
    const version = async id => (await api('people/' + id, 'GET', undefined, pat)).version;
    await api('people/merge', 'POST', { primaryId: quiet.id, duplicateId: person.id, primaryVersion: await version(quiet.id), duplicateVersion: await version(person.id) }, pat);
    assert.equal((await api('attachments/contact/' + quiet.id + '?purpose=example-private', 'GET', undefined, pat)).items.length, 1);

    const exported = await api('workspaces/' + pat.headers['X-Sylon-Workspace'] + '/export', 'GET', undefined, pat);
    assert.deepEqual(exported.attachments.map(row => row.purpose).sort(), ['example-file', 'example-file']);
    assert.deepEqual(exported.features, { example: { dates: 1 } });
    assert.ok(!JSON.stringify(exported).includes('ID.png') && !JSON.stringify(exported).includes(pdf));

    await api('attachments/' + attachment.id, 'DELETE', undefined, amy);
    await api('attachments/' + attachment.id, 'GET', undefined, amy, 404);
  } finally { await fixture.stop(); }
});

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
test('on PostgreSQL an attachment is a row beside the deal PDFs, which is what the nightly backup copies', { skip: !databaseURL, timeout: 180000 }, async () => {
  const namespace = 'feat_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const pool = new pg.Pool({ connectionString: databaseURL });
  const fixture = await agencyServer({ DATABASE_URL: databaseURL, SYLON_DATABASE_NAMESPACE: namespace, SYLON_DATABASE_LOCAL_TEST: '1' });
  const { api, call, amy } = fixture;
  try {
    const person = await api('people', 'POST', { name: 'Fictional Buyer' }, amy, 201);
    const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024 - 5, 1)]).toString('base64');
    const { attachment } = await api('attachments/contact/' + person.id, 'POST', { purpose: 'example-file', name: 'big.pdf', content: big }, amy, 201);
    const { rows } = await pool.query('SELECT name, octet_length(content) AS size FROM sylon_private.blobs WHERE namespace=$1', [namespace]);
    assert.equal(rows.length, 1);
    assert.ok(rows[0].name.endsWith('/documents/' + attachment.id), rows[0].name);
    assert.equal(Number(rows[0].size), 5 * 1024 * 1024);
    assert.equal((await (await call('attachments/' + attachment.id, 'GET', undefined, amy)).arrayBuffer()).byteLength, 5 * 1024 * 1024);
    await api('attachments/' + attachment.id, 'DELETE', undefined, amy);
    assert.equal((await pool.query('SELECT 1 FROM sylon_private.blobs WHERE namespace=$1', [namespace])).rowCount, 0);
  } finally {
    await fixture.stop();
    for (const table of ['state', 'store_meta', 'records', 'blobs']) await pool.query(`DELETE FROM sylon_private.${table} WHERE namespace=$1`, [namespace]);
    await pool.end();
    await closeDatabases();
  }
});
