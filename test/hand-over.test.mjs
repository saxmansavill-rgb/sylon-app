// Handing an agency to another member (docs/team-onboarding.md): the registry rules and races on their own, then the
// hosted server over HTTP on PostgreSQL.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { openAccounts } from '../src/accounts.mjs';
import { initializeDatabase } from '../src/postgres-storage.mjs';
import { openJsonStore } from '../src/store.mjs';
import { launch } from './hosted-server.mjs';

const password = 'a long fictional password';
const adminToken = 'test-only-operator-token-at-least-32-characters';
const agencyName = 'Fictional Realty';
const request = (accounts, result, headers = {}) => ({ headers: { cookie: accounts.sessionCookie(result.token).split(';')[0], ...headers } });
const status = (code, words) => error => error.status === code && (!words || words.test(error.message));
const nothing = { hasDatabase: () => true, forgetEmail: async () => {} };
const stored = async directory => (await openJsonStore(directory, 'accounts', () => ({}), () => {})).snapshot();

async function registry(run, url) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-hand-'));
  const namespace = 'hand_reg_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const database = url ? await initializeDatabase({ directory, connectionString: url, namespace, insecureLocal: true }) : null;
  try {
    const accounts = await openAccounts(directory, { adminToken, secure: true });
    const pat = await accounts.bootstrap({ email: 'pat@example.test', name: 'Fictional Pat', agencyName, password });
    const person = (result, extra = {}) => ({ id: result.info.account.id, result, req: request(accounts, result), ...extra });
    const owner = person(pat);
    // Invitations are accepted with a password, as on the pilot service.
    const join = async (name, role, by = owner) => {
      const invite = await accounts.inviteAgency(by.req, { email: name.toLowerCase() + '@example.test', role });
      return person(await accounts.accept({ token: invite.token, name: 'Fictional ' + name, password }));
    };
    const roleOf = who => accounts.session(who.req)?.workspace.role ?? null;
    const principals = async () => (await stored(directory)).agencies.flatMap(agency => agency.members.filter(row => row.role === 'principal').map(row => row.accountId));
    await run({ accounts, directory, owner, join, roleOf, principals });
  } finally {
    if (database) {
      for (const table of ['state', 'blobs', 'store_meta', 'records']) await database.query('DELETE FROM sylon_private.' + table + ' WHERE namespace=$1', [namespace]).catch(() => {});
      await database.close();
    }
    await rm(directory, { recursive: true, force: true });
  }
}
const give = (accounts, by, to, extra = {}) => accounts.handOver(by.req, { to: to.id, name: agencyName, password, ...extra });

test('the principal hands over: one principal, the old one an admin, both still signed in', () => registry(async ({ accounts, owner, join, roleOf, principals }) => {
  const ada = await join('Ada', 'admin');
  const kai = await join('Kai', 'agent');
  await accounts.updateAgency(owner.req, { action: 'save-team', name: 'Alpha', memberIds: [owner.id, kai.id] });
  await accounts.inviteAgency(owner.req, { email: 'new-admin@example.test', role: 'admin' });
  await accounts.inviteAgency(owner.req, { email: 'new-agent@example.test', role: 'agent' });
  const before = accounts.assistantFingerprint(kai.req);
  assert.equal(accounts.handOverFacts(owner.req).adminInvitations, 1);
  assert.deepEqual(accounts.handOverFacts(owner.req).members.map(row => row.name).sort(), ['Fictional Ada', 'Fictional Kai']);
  await give(accounts, owner, kai);
  assert.deepEqual(await principals(), [kai.id]);
  assert.equal(roleOf(owner), 'admin');
  assert.equal(roleOf(kai), 'principal');
  assert.notEqual(accounts.assistantFingerprint(kai.req), before);
  const summary = accounts.agency(kai.req);
  assert.deepEqual(summary.teams[0].memberIds, [owner.id, kai.id]);
  assert.deepEqual(summary.invites.map(row => row.email), ['new-agent@example.test'], 'the admin invitation stops, the agent one stays');
  assert.equal(accounts.session(kai.req).handOver.by, 'Fictional Pat');
  assert.equal(accounts.session(owner.req).handOver, null);
  // What the old principal could do is now the new one's.
  assert.throws(() => accounts.handOverFacts(owner.req), status(403));
  await assert.rejects(accounts.closeAgency(owner.req, { name: agencyName, password }), status(403));
  await assert.rejects(give(accounts, owner, ada), status(403));
  await assert.rejects(accounts.updateAgency(owner.req, { action: 'remove-member', id: kai.id }), status(403));
  await assert.rejects(accounts.inviteAgency(owner.req, { email: 'x@example.test', role: 'admin' }), status(403));
  await accounts.updateAgency(kai.req, { action: 'set-role', id: owner.id, role: 'agent' });
  // The account rule follows the role: the new principal cannot just leave, the old one can.
  await assert.rejects(accounts.deleteAccount(kai.req, { password }, nothing), status(409, /Hand it over/));
  const back = await accounts.signIn({ email: 'pat@example.test', password });
  await accounts.deleteAccount(request(accounts, back), { password }, nothing);
  assert.deepEqual(await principals(), [kai.id]);
}));

test('only the principal may, only to a current member, with the agency name and their password', () => registry(async ({ accounts, owner, join, principals }) => {
  const ada = await join('Ada', 'admin');
  const kai = await join('Kai', 'agent');
  const rory = await join('Rory', 'read-only');
  const gone = await join('Gone', 'agent');
  const out = await join('Out', 'agent');
  await accounts.updateAgency(owner.req, { action: 'remove-member', id: gone.id });
  await accounts.revoke(out.id);
  await accounts.inviteAgency(owner.req, { email: 'invited@example.test', role: 'agent' });
  // Another agency, whose principal knows these ids.
  const other = await accounts.invite({ email: 'oz@example.test' });
  const joined = await accounts.accept({ token: other.token, name: 'Fictional Oz', password });
  const oz = { id: joined.info.account.id, req: request(accounts, joined) };
  await accounts.createAgency(oz.req, { name: 'Fictional Other Realty' });
  for (const who of [ada, kai, rory]) {
    assert.throws(() => accounts.handOverFacts(who.req), status(403));
    // A wrong name, password or target tells them nothing different.
    for (const data of [{ to: kai.id, name: agencyName, password }, { to: 'nobody', name: 'wrong', password: 'wrong' }]) {
      await assert.rejects(accounts.handOver(who.req, data), status(403, /^Only the agency principal can hand over the agency\.$/));
    }
  }
  await assert.rejects(give(accounts, gone, kai), status(401));
  // The other principal reaches only their own agency, and cannot name ours.
  assert.deepEqual(accounts.handOverFacts(oz.req).members, []);
  await assert.rejects(accounts.handOver(oz.req, { to: kai.id, name: agencyName, password }), status(404));
  const agencyId = accounts.session(owner.req).workspace.id;
  await assert.rejects(accounts.handOver({ headers: { ...oz.req.headers, 'x-sylon-workspace': agencyId } }, { to: oz.id }), status(401));
  for (const to of [owner.id, gone.id, out.id, 'invited@example.test', oz.id, '', null, 7, ['x'], { id: kai.id }]) {
    await assert.rejects(accounts.handOver(owner.req, { to, name: agencyName, password }), status(404), String(to));
  }
  await assert.rejects(accounts.handOver(owner.req, null), status(404));
  await assert.rejects(give(accounts, owner, kai, { name: 'fictional realty' }), status(400));
  await assert.rejects(give(accounts, owner, kai, { name: undefined }), status(400));
  await assert.rejects(give(accounts, owner, kai, { password: undefined }), status(400));
  await assert.rejects(give(accounts, owner, kai, { password: 'not the password' }), status(403));
  assert.deepEqual((await principals()).sort(), [owner.id, oz.id].sort());
}));

test('a Google-only principal needs a sign-in from the last ten minutes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-hand-g-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const accounts = await openAccounts(directory, { adminToken, secure: true, onboardingEnabled: true });
  const google = (name, extra = {}) => accounts.verifiedAccount({ email: name + '@gmail.com', name, googleSubject: 'google-' + name, ...extra });
  const gina = await google('gina');
  const req = request(accounts, gina);
  await accounts.finishSetup(req, agencyName);
  const invite = await accounts.inviteAgency(req, { email: 'kai@gmail.com', role: 'agent' });
  const kai = await google('kai', { inviteToken: invite.token });
  assert.equal(accounts.handOverFacts(req).passwordRequired, false);
  const now = Date.now;
  t.after(() => { Date.now = now; });
  Date.now = () => now() + 11 * 60_000;
  await assert.rejects(accounts.handOver(req, { to: kai.info.account.id, name: agencyName }), status(403, /sign in with Google again/));
  const again = await google('gina');
  await accounts.handOver(request(accounts, again), { to: kai.info.account.id, name: agencyName });
  assert.equal(accounts.session(request(accounts, kai)).workspace.role, 'principal');
});

async function race(url) {
  // Each pair is started together, both ways round.
  const races = {
    'two hand-overs': [({ accounts, owner, kai }) => give(accounts, owner, kai), ({ accounts, owner, ada }) => give(accounts, owner, ada)],
    'removing the chosen member': [({ accounts, owner, kai }) => give(accounts, owner, kai),
      ({ accounts, ada, kai }) => accounts.updateAgency(ada.req, { action: 'remove-member', id: kai.id })],
    'the chosen member deleting their account': [({ accounts, owner, kai }) => give(accounts, owner, kai),
      ({ accounts, kai }) => accounts.deleteAccount(kai.req, { password }, nothing)],
    'the principal deleting their account': [({ accounts, owner, kai }) => give(accounts, owner, kai),
      ({ accounts, owner }) => accounts.deleteAccount(owner.req, { password }, nothing)],
    'closing the agency': [({ accounts, owner, kai }) => give(accounts, owner, kai),
      ({ accounts, owner }) => accounts.closeAgency(owner.req, { name: agencyName, password })]
  };
  for (const [name, pair] of Object.entries(races)) {
    for (const order of [pair, [...pair].reverse()]) {
      await registry(async ({ accounts, directory, owner, join }) => {
        const people = { accounts, owner, ada: await join('Ada', 'admin'), kai: await join('Kai', 'agent') };
        const results = await Promise.allSettled(order.map(run => run(people)));
        for (const result of results) if (result.status === 'rejected') assert.ok(result.reason.status >= 400 && result.reason.status < 500, name + ': ' + result.reason.stack);
        const state = await stored(directory);
        for (const agency of state.agencies) {
          const held = agency.members.filter(row => row.role === 'principal');
          assert.equal(held.length, 1, name);
          assert.ok(state.accounts.some(row => row.id === held[0].accountId && !row.revokedAt), name + ': the principal has an account');
        }
        if (name === 'two hand-overs') assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
      }, url);
    }
  }
}

const platformURL = process.env.SYLON_TEST_DATABASE_URL;
test('hand-overs racing each other and every way of leaving keep exactly one principal', { timeout: 120_000 }, () => race());
test('the same races with the registry in PostgreSQL', { skip: !platformURL, timeout: 180_000 }, () => race(platformURL));

test('handing over on the hosted server', { skip: !platformURL, timeout: 240000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-hand-http-'));
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const namespace = 'hand_' + suffix;
  const database = 'hand_team_' + suffix;
  const teamURL = new URL(platformURL);
  teamURL.pathname = '/' + database;
  const admin = new pg.Client({ connectionString: platformURL });
  await admin.connect();
  const output = [];
  const streams = new AbortController();
  let server;
  try {
    await admin.query('CREATE DATABASE ' + database);
    server = await launch(directory, namespace, platformURL, output);
    async function send(who, path, body, method = body === undefined ? 'GET' : 'POST', headers = {}) {
      const response = await fetch(server.address + '/api/' + path, { method,
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(who ? { Cookie: who.cookie } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await response.text();
      let data; try { data = JSON.parse(text); } catch {}
      return { status: response.status, data, text, cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    async function ok(who, path, body, method) {
      const result = await send(who, path, body, method);
      assert.ok(result.status < 300, path + ' ' + result.status + ' ' + result.text);
      return result;
    }
    const sign = async result => ({ cookie: result.cookie, id: result.data.account.id });
    const pat = await sign(await send(null, 'setup', { name: 'Fictional Pat', email: 'pat@example.test', password, agencyName }, 'POST',
      { Authorization: 'Bearer test-operator-code-that-is-long-enough' }));
    await ok(pat, 'onboarding/database', { connectionString: teamURL.href });
    await ok(pat, 'onboarding/team', { name: agencyName });
    // Invitations are emailed; the fictional mailbox holds their links.
    const member = async (name, role) => {
      const email = name.toLowerCase() + '@example.test';
      await ok(pat, 'team-invitations', { email, role, requestId: randomUUID() });
      let token;
      for (let tries = 0; !token && tries < 100; tries += 1) {
        const mail = await readFile(join(directory, 'mail.ndjson'), 'utf8').catch(() => '');
        token = mail.split('\n').filter(line => line.includes(email)).map(line => /#invite=([A-Za-z0-9_-]{43})/.exec(JSON.parse(line).text)?.[1]).find(Boolean);
        if (!token) await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.ok(token, 'an invitation for ' + email);
      return sign(await ok(null, 'session/accept-invite', { token, name: 'Fictional ' + name, password }));
    };
    const ada = await member('Ada', 'admin');
    const kai = await member('Kai', 'agent');
    const listing = await ok(pat, 'listings', { title: '1 Fictional Road', area: 'Gardens', price: 1000000, status: 'Active' });
    assert.ok(listing);

    // Kai's page keeps a stream open.
    const stream = await fetch(server.address + '/api/events', { headers: { Cookie: kai.cookie }, signal: streams.signal });
    let heard = '';
    const ended = (async () => { for await (const chunk of stream.body) heard += Buffer.from(chunk).toString(); })().catch(() => {});

    for (const who of [ada, kai]) {
      assert.equal((await send(who, 'agency/hand-over')).status, 403);
      assert.equal((await send(who, 'agency/hand-over', { to: kai.id, name: agencyName, password })).status, 403);
    }
    assert.equal((await send(null, 'agency/hand-over', { to: kai.id })).status, 401);
    const facts = (await ok(pat, 'agency/hand-over')).data;
    assert.equal(typeof facts.unlistedListings, 'number');
    assert.ok(!facts.members.some(row => row.id === pat.id));
    assert.ok(!JSON.stringify(facts).includes(teamURL.password));
    await ok(pat, 'agency/hand-over', { to: kai.id, name: agencyName, password });
    await ended;
    assert.match(heard, /"topics":\["session"\]/, 'the open page is told and its stream starts afresh');

    // The same sessions, with their new roles.
    assert.equal((await ok(kai, 'session')).data.workspace.role, 'principal');
    assert.equal((await ok(pat, 'session')).data.workspace.role, 'admin');
    assert.equal((await send(pat, 'agency/close', { name: agencyName, password })).status, 403);
    assert.equal((await send(pat, 'onboarding/database', { connectionString: teamURL.href })).status, 403);
    await ok(kai, 'onboarding/database', { connectionString: teamURL.href });
    await ok(kai, 'export');
    const activity = (await ok(ada, 'activity')).data.items.find(row => row.type === 'principal_changed');
    assert.equal(activity.actorName, 'Fictional Pat');
    assert.equal(activity.contact, 'Fictional Kai');
    assert.equal((await ok(ada, 'activity?type=principal_changed')).data.total, 1);
    const client = new pg.Client({ connectionString: teamURL.href });
    await client.connect();
    try {
      const found = JSON.stringify((await client.query('SELECT * FROM sylon_private.records')).rows);
      assert.match(found, /"agencyRole"/, 'the new principal is notified');
    } finally { await client.end(); }
    await ok(kai, 'agency/close', { name: agencyName, password });
  } finally {
    streams.abort();
    await server?.stop();
    const made = await admin.query('SELECT datname FROM pg_database WHERE datname=$1', [database]);
    if (made.rowCount) await admin.query('DROP DATABASE ' + database + ' WITH (FORCE)');
    for (const schema of ['state', 'blobs', 'store_meta', 'records']) {
      await admin.query('DELETE FROM sylon_private.' + schema + ' WHERE namespace=$1 OR namespace LIKE $2', [namespace, namespace + '/%']).catch(() => {});
    }
    await admin.end();
    await rm(directory, { recursive: true, force: true });
  }
});
