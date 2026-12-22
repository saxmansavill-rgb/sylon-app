// An owner who resets their database password reconnects it themselves. A role of its own stands in for the
// Supabase project's user, so the shared test server's own password is never changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { launch } from './hosted-server.mjs';
import { joinState } from '../src/record-layout.mjs';

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
const local = !!databaseURL && /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(databaseURL);
const accountPassword = 'a long test-only password';

test('an owner saves a new database password with the workspace open, after its connection is lost and after a restart', { skip: !local, timeout: 180000 }, async () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const role = 'pw_owner_' + suffix, platform = 'pw_platform_' + suffix, records = 'pw_team_' + suffix;
  const passwords = [1, 2, 3, 4].map(number => 'team-db-secret-' + number + '-' + suffix);
  const urlFor = (database, user, password) => { const url = new URL(databaseURL); url.pathname = '/' + database; if (user) { url.username = user; url.password = password; } return url.href; };
  const directory = await mkdtemp(join(tmpdir(), 'sylon-password-'));
  const admin = new pg.Client({ connectionString: databaseURL });
  const output = [], responses = [];
  let server, platformClient;
  await admin.connect();
  try {
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${passwords[0]}'`);
    await admin.query('CREATE DATABASE ' + platform);
    await admin.query(`CREATE DATABASE ${records} OWNER ${role}`);
    const start = () => launch(directory, 'pw_' + suffix, urlFor(platform), output);
    server = await start();

    async function send(who, path, { method = 'GET', body } = {}) {
      const response = await fetch(server.address + path, { method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(who ? { Cookie: who.cookie } : {}) }, body: body && JSON.stringify(body) });
      const text = await response.text();
      responses.push(text);
      let data; try { data = JSON.parse(text); } catch { data = undefined; }
      return { status: response.status, data, text, cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    async function ok(who, path, options) {
      const result = await send(who, path, options);
      assert(result.status < 300, path + ' ' + result.status + ' ' + result.text);
      return result.data;
    }
    const post = (who, path, body) => ok(who, path, { method: 'POST', body });
    const lastLink = async (email, key) => {
      const messages = (await readFile(join(directory, 'mail.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(message => message.to[0] === email);
      return new URLSearchParams(new URL(messages.at(-1).text.match(/https:\/\/sylon\.example\.test\/#[^\s]+/)[0]).hash.slice(1)).get(key);
    };

    await post(null, '/api/auth/register', { name: 'Owner', email: 'owner@example.test', requestId: 'password-owner-request' });
    const owner = { cookie: (await send(null, '/api/auth/verify-email', { method: 'POST', body: { token: await lastLink('owner@example.test', 'verify'), password: accountPassword } })).cookie };
    await post(owner, '/api/onboarding/database', { connectionString: urlFor(records, role, passwords[0]) });
    await post(owner, '/api/onboarding/team', { name: 'Fictional Realty' });
    const others = [];
    for (const kind of ['admin', 'agent']) {
      const email = kind + '@example.test';
      await post(owner, '/api/team-invitations', { email, role: kind, requestId: 'password-invite-' + kind + '-01' });
      others.push({ cookie: (await send(null, '/api/session/accept-invite', { method: 'POST', body: { token: await lastLink(email, 'invite'), name: kind, password: accountPassword } })).cookie });
    }
    const [adminMember, agent] = others;
    let titles = 0;
    const addListing = () => send(owner, '/api/listings', { method: 'POST', body: { title: 'House ' + ++titles, area: 'Cape Town', price: 1, status: 'Active' } });
    assert.equal((await addListing()).status, 201);

    platformClient = new pg.Client({ connectionString: urlFor(platform) });
    await platformClient.connect();
    // The saved connection, read the way the server reads its registry (record-layout.mjs).
    const saved = async () => {
      const meta = await platformClient.query("SELECT value FROM sylon_private.store_meta WHERE name='pilot/onboarding'");
      const records = await platformClient.query("SELECT collection,value FROM sylon_private.records WHERE name='pilot/onboarding' AND collection='connections' ORDER BY position");
      return joinState(meta.rows[0].value, records.rows.length ? new Map([['connections', records.rows.map(row => row.value)]]) : new Map()).connections[0];
    };

    // Changes the password and drops connections, as a reset in Supabase would. The writer lease can be kept.
    async function reset(password, { keepLease = true } = {}) {
      await admin.query(`ALTER ROLE ${role} PASSWORD '${password}'`);
      await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename=$1 ${keepLease ? "AND pid NOT IN (SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted)" : ''}`, [role]);
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    const unavailable = result => { assert.equal(result.status, 503, result.text); assert.equal(result.data.database, 'unavailable'); assert.match(result.data.error, /owner needs to reconnect/); };
    const submit = (who, body) => send(who, '/api/onboarding/database', { method: 'POST', body });

    // With the workspace open.
    await reset(passwords[1]);
    unavailable(await addListing());
    const health = await ok(owner, '/api/onboarding/database');
    assert.equal(health.canFix, true);
    assert.match(health.error, /password was not accepted/);
    assert.deepEqual(await ok(agent, '/api/onboarding/database'), { unavailable: true, canFix: false });
    const before = await saved();
    assert(before?.secret);
    for (const who of others) assert.equal((await submit(who, { databasePassword: passwords[1] })).status, 403);
    const wrong = await submit(owner, { databasePassword: 'team-db-secret-wrong-' + suffix });
    assert.equal(wrong.status, 400, wrong.text);
    assert.match(wrong.data.error, /password was not accepted/);
    const elsewhere = new URL(urlFor(records, role, passwords[1])); elsewhere.hostname = 'localhost';
    for (const url of [elsewhere.href, urlFor(records, 'postgres', passwords[1]), urlFor(platform, role, passwords[1])]) {
      assert.equal((await submit(owner, { connectionString: url })).status, 409);
    }
    assert.deepEqual(await saved(), before, 'nothing was overwritten');
    assert.deepEqual((await submit(owner, { databasePassword: passwords[1] })).data, { database: { connected: true } });
    const after = await saved();
    assert(after.revision !== before.revision && after.secret !== before.secret && after.testedAt >= before.testedAt);
    assert.equal((await addListing()).status, 201);
    assert.deepEqual(await ok(owner, '/api/onboarding/database'), { unavailable: false });

    // A dropped connection with the same password needs nobody: the next request reconnects.
    await reset(passwords[1], { keepLease: false });
    assert.equal((await addListing()).status, 201);

    // The writer lease was lost too: saving opens the workspace afresh.
    await reset(passwords[2], { keepLease: false });
    unavailable(await addListing());
    assert.equal((await submit(owner, { databasePassword: passwords[2] })).status, 200);
    assert.equal((await addListing()).status, 201);

    // After a restart the workspace cannot be opened at all until the owner saves the password.
    await server.stop();
    await reset(passwords[3]);
    server = await start();
    unavailable(await send(owner, '/api/workspace'));
    const asked = Date.now();
    unavailable(await send(agent, '/api/workspace'));
    assert(Date.now() - asked < 1000, 'a failed connection is not retried for every request');
    assert.equal((await ok(owner, '/api/onboarding/database')).canFix, true);
    // Pasting the whole URI with the new password works as well.
    assert.equal((await submit(owner, { connectionString: urlFor(records, role, passwords[3]) })).status, 200);
    assert.equal((await ok(agent, '/api/workspace')).listings.length, 4);

    // During an update the instance being replaced still holds the team's writer lease: the new one takes it over.
    await server.stop();
    const replaced = new pg.Client({ connectionString: urlFor(records, role, passwords[3]) });
    replaced.on('error', () => {});
    await replaced.connect();
    const held = await replaced.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked', ['sylon-writer:team_' + (await saved()).workspaceId.replaceAll('-', '')]);
    assert.equal(held.rows[0].locked, true);
    server = await start();
    assert.equal((await ok(agent, '/api/workspace')).listings.length, 4);
    await replaced.end().catch(() => {});

    for (const password of [...passwords, 'team-db-secret-wrong-' + suffix]) {
      assert(!responses.join('\n').includes(password), 'no password in responses');
      assert(!output.join('').includes(password), 'no password in server output');
    }
  } finally {
    if (server) await server.stop();
    await platformClient?.end();
    for (const name of [platform, records]) await admin.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)').catch(() => {});
    await admin.query('DROP ROLE IF EXISTS ' + role).catch(() => {});
    await admin.end();
    await rm(directory, { recursive: true, force: true });
  }
});
