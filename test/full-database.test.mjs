// A full Supabase project is read-only. After a restart the agency can still read its records, saves are refused with
// the reason, and saving returns by itself once space is freed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { launch } from './hosted-server.mjs';
import { initializeDatabase } from '../src/postgres-storage.mjs';

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
const local = !!databaseURL && /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(databaseURL);
const password = 'a long test-only password';
const photo = { contentType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEpQAAAABJRU5ErkJggg==' };

async function databases(names, work) {
  const admin = new pg.Client({ connectionString: databaseURL });
  await admin.connect();
  const urlFor = name => { const url = new URL(databaseURL); url.pathname = '/' + name; return url.href; };
  // As Supabase does when a project is full. Connections already open are dropped so the setting reaches every one.
  const setFull = async (name, full) => {
    await admin.query(`ALTER DATABASE ${name} ${full ? 'SET default_transaction_read_only = on' : 'RESET default_transaction_read_only'}`);
    if (full) await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1', [name]);
  };
  try {
    for (const name of names) await admin.query('CREATE DATABASE ' + name);
    await work({ urlFor, setFull });
  } finally {
    for (const name of names) await admin.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)');
    await admin.end();
  }
}

test('a full team database opens for reading after a restart and saves again once space is freed', { skip: !local, timeout: 120000 }, async () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const platform = 'full_platform_' + suffix, records = 'full_records_' + suffix;
  const directory = await mkdtemp(join(tmpdir(), 'sylon-full-'));
  let server;
  try {
    await databases([platform, records], async ({ urlFor, setFull }) => {
      try {
        const start = () => launch(directory, 'full_' + suffix, urlFor(platform), []);
        server = await start();
        let cookie;
        const send = async (path, body) => {
          const response = await fetch(server.address + path, { method: body ? 'POST' : 'GET',
            headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
          const text = await response.text();
          let data; try { data = JSON.parse(text); } catch {}
          cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
          return { status: response.status, data, text };
        };
        const post = async (path, body) => { const result = await send(path, body); assert(result.status < 300, path + ' ' + result.text); return result; };
        await post('/api/auth/register', { name: 'Owner', email: 'owner@example.test', requestId: 'full-owner-request-1' });
        const mail = JSON.parse((await readFile(join(directory, 'mail.ndjson'), 'utf8')).trim().split('\n')[0]);
        const token = new URLSearchParams(new URL(mail.text.match(/https:\/\/sylon\.example\.test\/#\S+/)[0]).hash.slice(1)).get('verify');
        await post('/api/auth/verify-email', { token, password });
        await post('/api/onboarding/database', { connectionString: urlFor(records) });
        await post('/api/onboarding/team', { name: 'Fictional Realty' });
        const listing = { title: 'Invented house', area: 'Cape Town', price: 1250000, status: 'Active', photo };
        const saved = await post('/api/listings', listing);
        await post('/api/people', { name: 'Fictional Buyer' });

        await setFull(records, true);
        await server.stop(); server = await start();
        const read = await send('/api/workspace');
        assert.equal(read.status, 200, read.text);
        assert.equal(read.data.listings[0].title, 'Invented house');
        assert.equal((await send('/api/people')).data.items[0].name, 'Fictional Buyer');
        assert.equal((await send(saved.data.record.photo.url)).status, 200);
        for (const [path, body] of [['/api/listings', listing], ['/api/people', { name: 'Refused' }]]) {
          const refused = await send(path, body);
          assert.equal(refused.status, 503, refused.text);
          assert.match(refused.data.error, /not accepting changes, so this was not saved/);
        }

        await setFull(records, false);
        const again = await send('/api/people', { name: 'Saved again' });
        assert.equal(again.status, 201, again.text);
        assert.deepEqual((await send('/api/people')).data.items.map(row => row.name).sort(), ['Fictional Buyer', 'Saved again']);
      } finally { await server?.stop(); }
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a read-only opening holds the same writer lease, and only a database that already has records opens', { skip: !local, timeout: 60000 }, async () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const records = 'full_lease_' + suffix, empty = 'full_empty_' + suffix;
  const directory = await mkdtemp(join(tmpdir(), 'sylon-lease-'));
  try {
    await databases([records, empty], async ({ urlFor, setFull }) => {
      const open = (name, folder, namespace = 'team_one') => initializeDatabase({ directory: join(directory, folder), connectionString: urlFor(name), namespace, team: true, insecureLocal: true });
      const first = await open(records, 'first');
      await first.query("INSERT INTO sylon_private.store_meta(namespace,name,value) VALUES('team_one','workspace','{}')");
      await first.close();
      await setFull(records, true); await setFull(empty, true);
      await assert.rejects(open(empty, 'empty'), { code: '25006' }, 'nothing to read, so it is not opened');
      await assert.rejects(open(records, 'stranger', 'team_two'), { code: '25006' }, 'another team has no records here');
      const owner = await open(records, 'owner');
      try {
        await assert.rejects(open(records, 'second'), /Another Sylon server owns/);
        assert.equal(owner.healthy, true);
      } finally { await owner.close(); }
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
