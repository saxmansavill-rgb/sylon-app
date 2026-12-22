// A shared server with several teams: it answers before every team is open, one team's database being away stays
// that team's problem, and large answers are compressed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { launch } from './hosted-server.mjs';

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
const local = !!databaseURL && /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(databaseURL);
const password = 'a long test-only password';

test('one team’s database being away leaves the others working, before and after a restart', { skip: !local, timeout: 180000 }, async () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const platform = 'load_platform_' + suffix, records = ['load_one_' + suffix, 'load_two_' + suffix];
  const urlFor = database => { const url = new URL(databaseURL); url.pathname = '/' + database; return url.href; };
  const directory = await mkdtemp(join(tmpdir(), 'sylon-load-'));
  const admin = new pg.Client({ connectionString: databaseURL });
  const output = [];
  let server;
  await admin.connect();
  try {
    for (const name of [platform, ...records]) await admin.query('CREATE DATABASE ' + name);
    const start = () => launch(directory, 'load_' + suffix, urlFor(platform), output);
    server = await start();
    async function send(who, path, { method = 'GET', body, headers } = {}) {
      const response = await fetch(server.address + path, { method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(who ? { Cookie: who.cookie } : {}), ...headers }, body: body && JSON.stringify(body) });
      const text = await response.text();
      let data; try { data = JSON.parse(text); } catch {}
      return { status: response.status, data, text, headers: response.headers, cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    const post = async (who, path, body) => {
      const result = await send(who, path, { method: 'POST', body });
      assert(result.status < 300, path + ' ' + result.status + ' ' + result.text);
      return result;
    };
    const owners = [];
    for (const [index, name] of records.entries()) {
      const email = 'owner' + index + '@example.test';
      await post(null, '/api/auth/register', { name: 'Owner', email, requestId: 'load-owner-request-' + index });
      const mail = (await readFile(join(directory, 'mail.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(row => row.to[0] === email).at(-1);
      const token = new URLSearchParams(new URL(mail.text.match(/https:\/\/sylon\.example\.test\/#\S+/)[0]).hash.slice(1)).get('verify');
      const owner = { cookie: (await post(null, '/api/auth/verify-email', { token, password })).cookie };
      await post(owner, '/api/onboarding/database', { connectionString: urlFor(name) });
      await post(owner, '/api/onboarding/team', { name: 'Fictional Realty ' + index });
      owners.push(owner);
    }
    const [first, second] = owners;
    for (let index = 0; index < 20; index++) {
      await post(first, '/api/listings', { title: 'Invented house ' + index, area: 'Cape Town', price: 1250000, status: 'Active' });
    }
    const large = await send(first, '/api/workspace', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(large.headers.get('content-encoding'), 'gzip');
    assert.equal(large.data.listings.length, 20);
    const saved = await send(first, '/api/listings', { method: 'POST', headers: { 'Accept-Encoding': 'gzip' },
      body: { title: 'Invented flat', area: 'Cape Town', price: 850000, status: 'Active',
        photo: { contentType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEpQAAAABJRU5ErkJggg==' } } });
    assert.equal(saved.status, 201, saved.text);
    assert.equal(saved.headers.get('content-encoding'), 'gzip');
    const photo = await send(first, saved.data.record.photo.url);
    assert.equal(photo.headers.get('cache-control'), 'private, max-age=600');
    const bare = await send(first, '/api/workspace', { headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(bare.headers.get('content-encoding'), null);

    // The second team's database stops taking connections, as a paused or deleted project does.
    await admin.query(`ALTER DATABASE ${records[1]} ALLOW_CONNECTIONS false`);
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1', [records[1]]);
    await server.stop(); output.length = 0; server = await start();
    assert.equal((await send(first, '/api/workspace')).status, 200);
    await post(first, '/api/listings', { title: 'Invented cottage', area: 'Durban', price: 990000, status: 'Draft' });
    const away = await send(second, '/api/workspace');
    assert.equal(away.status, 503, away.text);
    assert.equal(away.data.database, 'unavailable');
    assert.equal((await send(null, '/health')).status, 200);

    // Back again: nobody restarts anything.
    await admin.query(`ALTER DATABASE ${records[1]} ALLOW_CONNECTIONS true`);
    let back;
    for (let attempt = 0; attempt < 30 && back?.status !== 200; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      back = await send(second, '/api/workspace');
    }
    assert.equal(back.status, 200, back.text);
  } finally {
    await server?.stop();
    for (const name of [platform, ...records]) await admin.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)');
    await admin.end();
    await rm(directory, { recursive: true, force: true });
  }
});
