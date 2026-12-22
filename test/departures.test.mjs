// Closing an agency and deleting an account (docs/leaving.md): the registry rules on their own, then the hosted
// server over HTTP with two agencies on their own databases.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { openAccounts } from '../src/accounts.mjs';
import { openOnboarding } from '../src/onboarding.mjs';
import { openJsonStore } from '../src/store.mjs';
import { launch } from './hosted-server.mjs';

const password = 'a long fictional password';
const adminToken = 'test-only-operator-token-at-least-32-characters';
const request = (accounts, result, headers = {}) => ({ headers: { cookie: accounts.sessionCookie(result.token).split(';')[0], ...headers } });
const status = code => error => error.status === code;

async function registry(run) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-leave-'));
  const open = () => openAccounts(directory, { adminToken, secure: true, onboardingEnabled: true });
  try { await run({ directory, open, accounts: await open() }); }
  finally { await rm(directory, { recursive: true, force: true }); }
}
const nothing = { hasDatabase: () => true, forgetEmail: async () => {} };

const stored = async (directory, name) => (await openJsonStore(directory, name, () => ({}), () => {})).snapshot();

test('a Google account proves itself with a sign-in from the last ten minutes', t => registry(async ({ directory, accounts }) => {
  const signedIn = await accounts.verifiedAccount({ email: 'gina@gmail.com', name: 'Fictional Gina', googleSubject: 'google-gina' });
  const asked = accounts.leaving(request(accounts, signedIn));
  assert.equal(asked.passwordRequired, false);
  assert.equal(asked.signInRecent, true);
  // Eleven minutes later the same session is no longer enough.
  const now = Date.now;
  t.after(() => { Date.now = now; });
  Date.now = () => now() + 11 * 60_000;
  const later = accounts;
  assert.equal(later.leaving(request(later, signedIn)).signInRecent, false);
  await assert.rejects(later.closeAgency(request(later, signedIn), { name: 'Your team' }), error => error.status === 403 && /sign in with Google again/.test(error.message));
  await assert.rejects(later.deleteAccount(request(later, signedIn), {}, { ...nothing, hasDatabase: () => false }), status(403));
  // Signing in again is.
  const again = await later.verifiedAccount({ email: 'gina@gmail.com', name: 'Fictional Gina', googleSubject: 'google-gina' });
  await later.deleteAccount(request(later, again), {}, { ...nothing, hasDatabase: () => false });
  assert.equal(later.session(request(later, again)), null);
  assert.ok(!JSON.stringify(await stored(directory, 'accounts')).match(/gina|Gina|google-gina/), 'no name, address or Google id stays');
  // The same Google account later starts afresh.
  const fresh = await later.verifiedAccount({ email: 'gina@gmail.com', name: 'Fictional Gina', googleSubject: 'google-gina' });
  assert.notEqual(fresh.info.account.id, signedIn.info.account.id);
  assert.equal(fresh.info.workspaces.length, 1);
  assert.equal(fresh.info.onboarding.required, true);
}));

test('password attempts are limited together with sign-in, and only the owner closes', () => registry(async ({ accounts }) => {
  const owner = await accounts.bootstrap({ email: 'owner@example.test', name: 'Owner', agencyName: 'Fictional Realty', password });
  const req = request(accounts, owner);
  await assert.rejects(accounts.closeAgency(req, { name: 'fictional realty', password }), status(400));
  await assert.rejects(accounts.closeAgency(req, { password }), status(400));
  await assert.rejects(accounts.closeAgency(req, { name: 'Fictional Realty' }), status(400));
  await assert.rejects(accounts.deleteAccount(req, { password }, nothing), error => error.status === 409 && /Fictional Realty/.test(error.message));
  // A stale page of another workspace changes nothing.
  await assert.rejects(accounts.closeAgency(request(accounts, owner, { 'x-sylon-workspace': randomUUID() }), { name: 'Fictional Realty', password }), status(401));
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await assert.rejects(accounts.closeAgency(req, { name: 'Fictional Realty', password: 'not the password' }), status(403));
  }
  await assert.rejects(accounts.closeAgency(req, { name: 'Fictional Realty', password }), status(429));
  await assert.rejects(accounts.signIn({ email: 'owner@example.test', password }), status(429));
  assert.equal(accounts.session(req).workspace.name, 'Fictional Realty');
}));

test('a server that stops half way finishes erasing a closed agency when it starts', () => registry(async ({ directory, open, accounts }) => {
  const env = { SYLON_TEAM_ONBOARDING: '1', SYLON_SECRET_KEY: 'test-only-master-key-that-is-long-enough' };
  const start = async registryAccounts => openOnboarding({ directory, accounts: registryAccounts, origin: new URL('https://sylon.example.test'), env,
    verifyDatabase: async () => {} });
  const owner = await accounts.bootstrap({ email: 'owner@example.test', name: 'Owner', agencyName: 'Fictional Realty', password });
  const onboarding = await start(accounts);
  await onboarding.connectDatabase(request(accounts, owner), { connectionString: 'postgresql://sylon:fictional-password@aws-0-eu-west-1.pooler.supabase.com:5432/postgres' });
  const id = owner.info.workspace.id;
  assert.ok(onboarding.databaseForWorkspace(id));
  // The registry of accounts is saved, then the server dies before anything else.
  await accounts.closeAgency(request(accounts, owner), { name: 'Fictional Realty', password });
  assert.equal(accounts.activeWorkspace(id), false);
  const restarted = await open();
  assert.deepEqual(restarted.closedAgencyIds(), [id]);
  const after = await start(restarted);
  assert.equal(after.databaseForWorkspace(id), null);
  const saved = await stored(directory, 'onboarding');
  assert.deepEqual(saved.connections, []);
  const kept = await stored(directory, 'accounts');
  assert.deepEqual(Object.keys(kept.closedAgencies[0]).sort(), ['closedAt', 'id']);
  assert.deepEqual(kept.agencies, []);
  // Signing in again reaches the page for someone in no team, which opens no records.
  const lobby = await restarted.signIn({ email: 'owner@example.test', password });
  assert.equal(lobby.info.account, null);
  assert.equal(lobby.info.lobby.email, 'owner@example.test');
  assert.equal(restarted.session(request(restarted, lobby)), null);
  await assert.rejects(restarted.switchWorkspace(request(restarted, lobby), id), status(401));
  await assert.rejects(restarted.startTeam(request(restarted, lobby), id), status(404));
  await restarted.startTeam(request(restarted, lobby), '');
  await restarted.startTeam(request(restarted, lobby), ''); // a second click makes no second team
  const session = restarted.session(request(restarted, lobby));
  assert.equal(session.onboarding.required, true);
  assert.equal(session.workspaces.length, 1);
}));

const platformURL = process.env.SYLON_TEST_DATABASE_URL;

test('closing an agency and deleting accounts on the hosted server', { skip: !platformURL, timeout: 240000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-leave-http-'));
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const namespace = 'leave_' + suffix;
  const admin = new pg.Client({ connectionString: platformURL });
  await admin.connect();
  const databases = ['alpha', 'beta'].map(name => 'leave_' + name + '_' + suffix);
  const urls = databases.map(name => { const url = new URL(platformURL); url.pathname = '/' + name; return url.href; });
  const output = [];
  let server;
  try {
    for (const name of databases) await admin.query('CREATE DATABASE ' + name);
    server = await launch(directory, namespace, platformURL, output);

    async function send(who, path, { method = 'GET', body, headers = {} } = {}) {
      const response = await fetch(server.address + path, { method, redirect: 'manual',
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(who ? { Cookie: who.cookie } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await response.text();
      let data; try { data = JSON.parse(text); } catch {}
      return { status: response.status, data, text, cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    async function expect(code, who, path, options) {
      const result = await send(who, path, options);
      assert.equal(result.status, code, (options?.method ?? 'GET') + ' ' + path + ' ' + result.status + ' ' + result.text);
      return result;
    }
    const post = async (who, path, body, code) => {
      const result = await send(who, path, { method: 'POST', body });
      assert.ok(code ? result.status === code : result.status < 300, 'POST ' + path + ' ' + result.status + ' ' + result.text);
      return result;
    };
    const lastLink = async (email, key) => {
      const messages = (await readFile(join(directory, 'mail.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(message => message.to[0] === email);
      return new URLSearchParams(new URL(messages.at(-1).text.match(/https:\/\/sylon\.example\.test\/#[^\s]+/)[0]).hash.slice(1)).get(key);
    };
    async function register(label) {
      const email = label + '@example.test';
      await post(null, '/api/auth/register', { name: 'Fictional ' + label, email, requestId: 'register-' + label + '-request' });
      const result = await post(null, '/api/auth/verify-email', { token: await lastLink(email, 'verify'), password });
      return { cookie: result.cookie, id: result.data.account.id, email, workspace: result.data.workspace.id };
    }
    async function agency(label, name, teamURL) {
      const owner = await register(label);
      await post(owner, '/api/onboarding/database', { connectionString: teamURL });
      await post(owner, '/api/onboarding/team', { name });
      return owner;
    }
    let invitations = 0;
    async function invite(owner, label, role = 'agent') {
      const email = label + '@example.test';
      await post(owner, '/api/team-invitations', { email, role, requestId: 'invitation-' + (invitations += 1) + '-' + suffix });
      return { email, token: await lastLink(email, 'invite') };
    }
    async function member(owner, label, role) {
      const { email, token } = await invite(owner, label, role);
      const result = await post(null, '/api/session/accept-invite', { token, name: 'Fictional ' + label, password });
      return { cookie: result.cookie, id: result.data.account.id, email, workspace: owner.workspace };
    }
    const signIn = async (email, token) => {
      const result = await post(null, '/api/session/sign-in', { email, password, ...(token ? { token } : {}) });
      return { cookie: result.cookie, email, data: result.data };
    };

    const alpha = await agency('alpha-owner', 'Alpha Realty', urls[0]);
    const beta = await agency('beta-owner', 'Beta Homes', urls[1]);
    const people = {
      admin: await member(alpha, 'alpha-admin', 'admin'), manager: await member(alpha, 'alpha-manager', 'branch-manager'),
      agent: await member(alpha, 'alpha-agent'), reader: await member(alpha, 'alpha-reader', 'read-only'), both: await member(alpha, 'both-agent')
    };
    const betaInvite = await invite(beta, 'both-agent');
    const bothInBeta = await signIn('both-agent@example.test', betaInvite.token);
    const pending = await invite(alpha, 'alpha-later');

    const person = (await post(alpha, '/api/people', { name: '=HYPERLINK("x") Zanzibar', phones: ['082 111 2222', '+44 7911 123456'], ownerId: people.agent.id })).data;
    const deal = (await post(alpha, '/api/deals', { title: 'Alpha Zanzibar Deal', contactId: person.id })).data;
    await post(alpha, '/api/deals/' + deal.id + '/documents', { name: 'mandate.pdf', content: Buffer.from('%PDF-1.4\nfictional\n%%EOF').toString('base64') });
    const source = (await post(alpha, '/api/leads/settings', { action: 'save-source', kind: 'website', label: 'Alpha website' })).data.source;
    const sourceKey = (await post(alpha, '/api/leads/settings', { action: 'rotate-key', sourceId: source.id })).data.key;
    await post(alpha, '/api/channels/whatsapp', { phoneNumberId: '100000000000001', accessToken: 'fictional-access-token-alpha-0000', appSecret: 'a'.repeat(32) });
    const mailbox = (await post(alpha, '/api/channels/email', {})).data.email;
    assert.ok(mailbox.address);

    // Download records: who may, and that no key, token or fingerprint is in the file.
    const full = await expect(200, alpha, '/api/export');
    assert.equal((await expect(200, alpha, '/api/workspaces/' + alpha.workspace + '/export')).text, full.text);
    assert.match(full.text, /Alpha Zanzibar Deal/);
    assert.match(full.text, /mandate\.pdf/);
    for (const secret of [sourceKey, 'fictional-access-token', 'a'.repeat(32), urls[0], 'keyHash', 'digest', '"key"', 'secret', 'token', 'password', '"hash"']) {
      assert.ok(!full.text.includes(secret), 'the records file holds ' + secret);
    }
    await expect(200, people.admin, '/api/export');
    for (const who of [people.manager, people.agent, people.reader]) await expect(403, who, '/api/export');
    await expect(404, beta, '/api/workspaces/' + alpha.workspace + '/export');
    await expect(401, null, '/api/export');
    const csv = (await expect(200, people.reader, '/api/people.csv')).text;
    assert.ok(csv.includes('"(+27) 82 111 2222|(+) 447911123456"'), csv);
    assert.ok(csv.includes('"\'=HYPERLINK'), csv);
    await expect(403, people.agent, '/api/people.csv');
    assert.ok(!(await expect(200, beta, '/api/export')).text.includes('Zanzibar'));

    // A service that ran 2.4 still holds a copy of its accounts from before they became records.
    const oldCopies = async () => (await admin.query('SELECT name FROM sylon_private.state WHERE namespace=$1 ORDER BY name', [namespace])).rows.map(row => row.name);
    for (const name of ['pilot/accounts', 'pilot/onboarding', 'pilot/never-converted']) {
      await admin.query('INSERT INTO sylon_private.state(namespace,name,value) VALUES($1,$2,$3)', [namespace, name, { agencies: [{ name: 'Alpha Realty' }] }]);
    }

    // Only the owner closes, only their own agency, with its exact name and their password.
    const close = { name: 'Alpha Realty', password };
    for (const who of Object.values(people)) await post(who, '/api/agency/close', close, 403);
    await post(beta, '/api/agency/close', close, 400);
    await expect(401, beta, '/api/agency/close', { method: 'POST', body: close, headers: { 'X-Sylon-Workspace': alpha.workspace } });
    await post(alpha, '/api/agency/close', { name: 'Alpha realty', password }, 400);
    await post(alpha, '/api/agency/close', { name: 'Alpha Realty', password: 'not the password' }, 403);
    assert.equal((await oldCopies()).length, 3);
    await expect(403, alpha, '/api/agency/close', { method: 'POST', body: close, headers: { Origin: 'https://elsewhere.example.test' } });
    await expect(415, alpha, '/api/agency/close', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: close });
    await post(null, '/api/agency/close', close, 401);
    const blocked = await post(alpha, '/api/account/delete', { password }, 409);
    assert.match(blocked.data.error, /Alpha Realty/);
    assert.deepEqual((await expect(200, alpha, '/api/account/leaving')).data.owned, ['Alpha Realty']);
    await expect(200, people.agent, '/api/workspace');

    const teamRows = async database => {
      const client = new pg.Client({ connectionString: urls[database] });
      await client.connect();
      try { return Number((await client.query('SELECT count(*) FROM sylon_private.records')).rows[0].count); } finally { await client.end(); }
    };
    const before = await teamRows(0);

    // Two clicks at once close it once; a save racing it either lands first or is refused.
    const [first, second, racing] = await Promise.all([
      send(alpha, '/api/agency/close', { method: 'POST', body: close }),
      send(alpha, '/api/agency/close', { method: 'POST', body: close }),
      send(people.agent, '/api/conversations', { method: 'POST', body: { contact: 'Racing caller', channel: 'Phone', notes: 'Fictional' } })]);
    assert.deepEqual([first.status, second.status].sort(), [200, 401], first.text + second.text);
    assert.ok([201, 401].includes(racing.status), racing.text);
    const owner = { cookie: (first.status === 200 ? first : second).cookie };
    assert.deepEqual(await oldCopies(), ['pilot/never-converted'], 'the old copy goes, and only what was converted');
    assert.ok(await teamRows(0) >= before, 'nothing is deleted in the agency\'s own database');

    for (const who of [alpha, ...Object.values(people)]) await expect(401, who, '/api/workspace');
    await expect(401, owner, '/api/workspace');
    await expect(401, owner, '/api/export');
    const lobby = (await expect(200, owner, '/api/session')).data;
    assert.equal(lobby.account, null);
    assert.equal(lobby.lobby.email, alpha.email);
    assert.deepEqual(lobby.lobby.workspaces, []);
    await post(null, '/api/auth/invite-info', { token: pending.token }, 400);
    await post(null, '/api/session/accept-invite', { token: pending.token, name: 'Fictional later', password }, 400);
    await expect(404, null, '/webhooks/whatsapp/' + alpha.workspace + '?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1');
    await expect(404, null, '/lead-form/' + alpha.workspace + '/' + source.id + '/info');
    await expect(404, null, '/webhooks/leads/' + alpha.workspace + '/' + source.id, { method: 'POST', body: {}, headers: { Authorization: 'Bearer ' + sourceKey } });

    // Sylon's own database keeps the id and the date, and nothing saved for the agency.
    const platformText = async () => JSON.stringify([
      (await admin.query('SELECT name,value FROM sylon_private.store_meta WHERE namespace=$1', [namespace])).rows,
      (await admin.query('SELECT name,collection,value FROM sylon_private.records WHERE namespace=$1', [namespace])).rows]);
    let stored = await platformText();
    assert.ok(!stored.includes('Alpha Realty'));
    assert.ok(!stored.includes(mailbox.address.split('@')[0]));
    assert.ok(!stored.includes('100000000000001'));
    const rows = async (name, collection) => (await admin.query('SELECT value FROM sylon_private.records WHERE namespace=$1 AND name=$2 AND collection=$3', [namespace, name, collection])).rows.map(row => row.value);
    const registry = JSON.stringify([
      (await admin.query("SELECT value FROM sylon_private.store_meta WHERE namespace=$1 AND name='pilot/onboarding'", [namespace])).rows,
      (await admin.query("SELECT value FROM sylon_private.records WHERE namespace=$1 AND name='pilot/onboarding' AND collection IN ('connections','channels','outbox')", [namespace])).rows]);
    assert.ok(!registry.includes(alpha.workspace) && registry.includes(beta.workspace));

    // The person in two agencies keeps the other one.
    const stillBeta = await signIn('both-agent@example.test');
    assert.equal(stillBeta.data.workspace.name, 'Beta Homes');
    assert.deepEqual(stillBeta.data.workspaces.map(row => row.name), ['Beta Homes']);
    await expect(200, stillBeta, '/api/workspace');

    // Someone whose only agency closed signs in to the same page, and can delete their account there.
    const orphan = await signIn('alpha-agent@example.test');
    assert.equal(orphan.data.lobby.email, 'alpha-agent@example.test');
    await post(orphan, '/api/account/delete', { password: 'not the password' }, 403);
    await post(orphan, '/api/account/delete', { password });
    await post(null, '/api/session/sign-in', { email: 'alpha-agent@example.test', password }, 401);

    // The owner sets up a new team, then deletes the account: a team never set up goes with it.
    await post(owner, '/api/account/team', {});
    const setup = (await expect(200, owner, '/api/session')).data;
    assert.equal(setup.onboarding.required, true);
    assert.equal(setup.workspaces.length, 1);
    await post(owner, '/api/account/delete', { password });
    assert.equal((await expect(200, owner, '/api/session')).data.account, null);
    stored = await platformText();
    assert.ok(!stored.includes(alpha.email) && !stored.includes('Fictional alpha-owner') && !stored.includes(alpha.id + '@'));
    const tombstone = (await rows('pilot/accounts', 'accounts')).find(row => row.id === alpha.id);
    assert.deepEqual(Object.keys(tombstone).sort(), ['deletedAt', 'id', 'revokedAt', 'workspaceId']);
    const again = await register('alpha-owner');
    assert.notEqual(again.id, alpha.id);
    assert.equal((await expect(200, again, '/api/session')).data.workspaces.length, 1);

    // Deleting an account that still belongs to an agency behaves like removing the member.
    const mine = (await post(stillBeta, '/api/conversations', { contact: 'Kept caller', channel: 'Phone', notes: 'Fictional' })).data.record;
    assert.ok(mine.id);
    const otherDevice = await signIn('both-agent@example.test');
    await post(stillBeta, '/api/account/delete', { password });
    await expect(401, otherDevice, '/api/workspace');
    await expect(401, bothInBeta, '/api/workspace');
    const members = (await expect(200, beta, '/api/agency')).data.agency.members;
    assert.equal(members.length, 1);
    assert.match((await expect(200, beta, '/api/export')).text, /Kept caller/);
    await expect(200, beta, '/api/activity');
    assert.ok(!(await platformText()).includes('both-agent@example.test'));

    // Closing works when the agency's database cannot be reached.
    await admin.query('ALTER DATABASE ' + databases[1] + ' ALLOW_CONNECTIONS false');
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1', [databases[1]]);
    await server.stop();
    server = await launch(directory, namespace, platformURL, output);
    await expect(503, beta, '/api/workspace');
    await post(beta, '/api/agency/close', { name: 'Beta Homes', password });
    await expect(401, beta, '/api/workspace');
    await server.stop();
    server = await launch(directory, namespace, platformURL, output);
    await expect(401, beta, '/api/workspace');
    assert.ok(!(await platformText()).includes('Beta Homes'));
    assert.ok(!output.join('').includes(password));
  } finally {
    await server?.stop();
    for (const name of databases) await admin.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)').catch(() => {});
    await admin.query('DELETE FROM sylon_private.records WHERE namespace=$1', [namespace]).catch(() => {});
    await admin.query('DELETE FROM sylon_private.state WHERE namespace=$1', [namespace]).catch(() => {});
    await admin.query('DELETE FROM sylon_private.store_meta WHERE namespace=$1', [namespace]).catch(() => {});
    await admin.end();
    await rm(directory, { recursive: true, force: true });
  }
});
