import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { backupStorage, backupStorageSettings } from '../src/backup-storage.mjs';
import { backupDue, listBackups, openBuffer, readManifest, restoreDatabase, restoreFiles, runBackup, sealBuffer, scheduleBackups } from '../src/backups.mjs';
import { secretBox } from '../src/onboarding-secrets.mjs';
import { prepareSchema } from '../src/postgres-storage.mjs';
import { splitState } from '../src/record-layout.mjs';

const storageKey = 'fictional-service-role-key-for-tests';

// A stand-in for an S3-compatible bucket (Backblaze B2): PUT, GET, DELETE and ListObjectsV2, in memory.
async function fakeS3() {
  const objects = new Map();
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const url = new URL(request.url, 'http://s3.test');
    if (!/^AWS4-HMAC-SHA256 Credential=test-key-id\/\d{8}\/eu-test-001\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/.test(request.headers.authorization ?? '')) {
      return response.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>');
    }
    const [, bucket, ...rest] = url.pathname.split('/');
    assert.equal(bucket, 'sylon-backups-test');
    const key = rest.map(decodeURIComponent).join('/');
    if (request.method === 'PUT') { objects.set(key, Buffer.concat(chunks)); return response.writeHead(200).end(); }
    if (request.method === 'DELETE') { objects.delete(key); return response.writeHead(204).end(); }
    if (request.method === 'GET' && key) {
      return objects.has(key) ? response.writeHead(200).end(objects.get(key)) : response.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>');
    }
    const prefix = url.searchParams.get('prefix') ?? '';
    const all = [...objects.keys()].filter(name => name.startsWith(prefix)).sort();
    const start = Number(url.searchParams.get('continuation-token') ?? 0);
    const page = all.slice(start, start + 2); // tiny pages exercise continuation
    const more = start + 2 < all.length;
    response.writeHead(200, { 'Content-Type': 'application/xml' }).end(`<ListBucketResult>${page.map(name => `<Contents><Key>${name.replaceAll('&', '&amp;')}</Key><Size>${objects.get(name).length}</Size></Contents>`).join('')}<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ''}</ListBucketResult>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { objects, endpoint: 'http://127.0.0.1:' + server.address().port, close: () => new Promise(resolve => server.close(resolve)) };
}

// A stand-in for the parts of Supabase Storage the backups use: bucket check, folder listing, get and put.
async function fakeFiles() {
  const objects = new Map();
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(request.url, 'http://storage.test');
    const send = (status, value) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (request.headers.authorization !== 'Bearer ' + storageKey) return send(403, { error: 'Unauthorized' });
    if (url.pathname === '/storage/v1/bucket/sylon-files') return send(200, { id: 'sylon-files', public: false });
    if (url.pathname === '/storage/v1/object/list/sylon-files') {
      const { prefix, limit, offset } = JSON.parse(body);
      const base = prefix ? prefix + '/' : '';
      const children = new Map();
      for (const [name, bytes] of objects) {
        if (!name.startsWith(base)) continue;
        const [first, ...more] = name.slice(base.length).split('/');
        children.set(first, more.length ? { name: first, id: null, metadata: null } : { name: first, id: randomUUID(), metadata: { size: bytes.length } });
      }
      return send(200, [...children.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(offset, offset + limit));
    }
    const match = url.pathname.match(/^\/storage\/v1\/object\/sylon-files\/(.+)$/);
    if (!match) return send(404, { statusCode: '404', error: 'not_found' });
    const name = match[1].split('/').map(decodeURIComponent).join('/');
    if (request.method === 'POST') { objects.set(name, body); return send(200, { Key: name }); }
    if (!objects.has(name)) return send(404, { statusCode: '404', error: 'not_found' });
    response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(objects.get(name));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { objects, origin: 'http://127.0.0.1:' + server.address().port, close: () => new Promise(resolve => server.close(resolve)) };
}

const settingsEnv = endpoint => ({ SYLON_DATABASE_LOCAL_TEST: '1', SYLON_BACKUP_ENDPOINT: endpoint, SYLON_BACKUP_REGION: 'eu-test-001', SYLON_BACKUP_BUCKET: 'sylon-backups-test',
  SYLON_BACKUP_KEY_ID: 'test-key-id', SYLON_BACKUP_SECRET: 'test-secret-value', SYLON_BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64url') });

test('backup settings are all-or-nothing and checked', () => {
  assert.equal(backupStorageSettings({}), null);
  assert.throws(() => backupStorageSettings({ SYLON_BACKUP_BUCKET: 'x' }), /Missing: SYLON_BACKUP_ENDPOINT, SYLON_BACKUP_KEY_ID/);
  const env = { SYLON_BACKUP_ENDPOINT: 'https://s3.eu-central-003.backblazeb2.com', SYLON_BACKUP_BUCKET: 'sylon-backups-staging-x1y2z3',
    SYLON_BACKUP_KEY_ID: 'id', SYLON_BACKUP_SECRET: 'secret', SYLON_BACKUP_ENCRYPTION_KEY: 'k'.repeat(43) };
  assert.deepEqual(backupStorageSettings(env), { endpoint: 'https://s3.eu-central-003.backblazeb2.com', region: 'eu-central-003', bucket: 'sylon-backups-staging-x1y2z3',
    keyId: 'id', secret: 'secret', encryptionKey: 'k'.repeat(43), keepDays: 30 });
  assert.throws(() => backupStorageSettings({ ...env, SYLON_BACKUP_ENDPOINT: 'http://s3.eu-central-003.backblazeb2.com' }), /bucket endpoint/);
  assert.throws(() => backupStorageSettings({ ...env, SYLON_BACKUP_ENDPOINT: 'https://s3.eu-central-003.backblazeb2.com/bucket' }), /bucket endpoint/);
  assert.throws(() => backupStorageSettings({ ...env, SYLON_BACKUP_ENCRYPTION_KEY: 'short' }), /at least 32/);
  assert.throws(() => backupStorageSettings({ ...env, SYLON_BACKUP_KEEP_DAYS: '3' }), /KEEP_DAYS/);
});

test('sealed files open only with the same key', () => {
  const key = randomBytes(32);
  const sealed = sealBuffer(key, Buffer.from('photo bytes'));
  assert.equal(sealed.subarray(0, 8).toString(), 'SYLONBK1');
  assert.equal(openBuffer(key, sealed).toString(), 'photo bytes');
  assert.throws(() => openBuffer(randomBytes(32), sealed), /could not be decrypted/);
  sealed[30] ^= 1;
  assert.throws(() => openBuffer(key, sealed), /could not be decrypted/);
});

test('the S3 client lists past a page, reads back bytes and deletes', async () => {
  const s3 = await fakeS3();
  try {
    const storage = backupStorage(backupStorageSettings(settingsEnv(s3.endpoint)));
    const bytes = randomBytes(5000);
    for (const name of ['a', 'b & c', 'd/e', 'f']) await storage.putBuffer('files/' + name, bytes);
    assert.deepEqual((await storage.list('files/')).map(row => row.key), ['files/a', 'files/b & c', 'files/d/e', 'files/f']);
    assert.ok((await storage.getBuffer('files/d/e')).equals(bytes));
    await storage.remove('files/a');
    await assert.rejects(storage.getBuffer('files/a'), error => error.code === 'ENOENT');
  } finally { await s3.close(); }
});

test('the nightly schedule runs once a night, catches up after 30 hours and waits after a failure', () => {
  const at = (day, hour, minute = 0) => Date.UTC(2026, 11, day, hour, minute);
  assert.equal(backupDue({ time: at(10, 0, 15), last: at(9, 0, 10) }), true);
  assert.equal(backupDue({ time: at(10, 0, 30), last: at(10, 0, 16) }), false, 'already done tonight');
  assert.equal(backupDue({ time: at(10, 3, 45), last: at(9, 0, 10) }), true, 'still inside the night window');
  assert.equal(backupDue({ time: at(10, 9), last: at(10, 0, 20) }), false, 'done tonight');
  assert.equal(backupDue({ time: at(10, 9), last: at(9, 4) }), false, 'daytime, 29 hours: waits for the night');
  assert.equal(backupDue({ time: at(10, 9), last: at(9, 1) }), true, 'over 30 hours: catch up now');
  assert.equal(backupDue({ time: at(10, 0, 15), last: 0 }), true, 'no backup yet');
  assert.equal(backupDue({ time: at(10, 0, 15), last: at(9, 0, 10), retryAt: at(10, 2) }), false, 'waiting after a failure');
  assert.equal(scheduleBackups({ env: { SYLON_MODE: 'pilot', SYLON_BACKUP_SCHEDULE: 'off' } }), null);
  assert.equal(scheduleBackups({ env: { SYLON_MODE: 'demo' } }), null);
  assert.equal(scheduleBackups({ env: { SYLON_MODE: 'pilot' } }), null, 'not configured');
});

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
test('a backup of the platform, a team and the file bucket restores exactly', { skip: !databaseURL, timeout: 240000 }, async () => {
  const s3 = await fakeS3();
  const files = await fakeFiles();
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const platform = 'bkp_' + suffix;
  const workspaceId = randomUUID();
  const team = 'team_' + workspaceId.replaceAll('-', '');
  const secret = randomBytes(32).toString('base64url');
  const env = { ...settingsEnv(s3.endpoint), DATABASE_URL: databaseURL, SYLON_DATABASE_NAMESPACE: platform, SYLON_SECRET_KEY: secret,
    SYLON_FILE_STORAGE_URL: files.origin, SYLON_FILE_STORAGE_KEY: storageKey, SYLON_ENVIRONMENT: 'test' };
  const pool = new pg.Pool({ connectionString: databaseURL });
  const rows = async namespace => ({
    meta: (await pool.query('SELECT name,value,version FROM sylon_private.store_meta WHERE namespace=$1 ORDER BY name', [namespace])).rows,
    records: (await pool.query('SELECT name,collection,id,position,value FROM sylon_private.records WHERE namespace=$1 ORDER BY name,collection,id', [namespace])).rows,
    blobs: (await pool.query('SELECT name,content FROM sylon_private.blobs WHERE namespace=$1 ORDER BY name', [namespace])).rows,
    state: (await pool.query('SELECT name,value FROM sylon_private.state WHERE namespace=$1 ORDER BY name', [namespace])).rows
  });
  try {
    const client = await pool.connect();
    try { await prepareSchema(client); } finally { client.release(); }
    const photo = randomBytes(300_000);
    for (const namespace of [platform, team]) {
      await pool.query('INSERT INTO sylon_private.store_meta(namespace,name,value,version) VALUES($1,$2,$3,7)', [namespace, 'pilot/workspace', { settings: { name: 'Fictional Realty ' + namespace } }]);
      // One statement, so the test stays quick against a remote database too.
      await pool.query(`INSERT INTO sylon_private.records(namespace,name,collection,id,position,value)
        SELECT $1, 'pilot/workspace', CASE WHEN i % 2 = 1 THEN 'contacts' ELSE 'listings' END, 'id-' || i, i + 0.5,
          jsonb_build_object('title', 'Erf ' || i || ' – Café', 'price', i * 1000, 'tags', jsonb_build_array('a', 'é'))
        FROM generate_series(0, 449) AS i`, [namespace]);
      await pool.query('INSERT INTO sylon_private.blobs(namespace,name,content) VALUES($1,$2,$3)', [namespace, 'photos/' + namespace, photo]);
      await pool.query('INSERT INTO sylon_private.state(namespace,name,value) VALUES($1,$2,$3)', [namespace, 'legacy', { old: true }]);
    }
    const box = secretBox(secret);
    // The registry as the server stores it (record-layout.mjs): connection rows have no id, so they stay inline in
    // store_meta. (A hand-made connections record once hid that the backup looked only in records.)
    const registry = splitState({ registrations: [], connections: [{ workspaceId, secret: box.seal(databaseURL, 'database/' + workspaceId), revision: randomUUID(), testedAt: 1 }] });
    assert.deepEqual(registry.meta.collections, ['registrations']);
    await pool.query('INSERT INTO sylon_private.store_meta(namespace,name,value,version) VALUES($1,$2,$3,1)', [platform, 'pilot/onboarding', registry.meta]);
    files.objects.set(platform + '/pilot/workspaces/' + workspaceId + '/photos/one', randomBytes(2000));
    files.objects.set(platform + '/pilot/workspaces/' + workspaceId + '/documents/two', Buffer.from('%PDF-1.4 fictional'));
    const before = { platform: await rows(platform), team: await rows(team) };

    let time = Date.UTC(2026, 11, 10, 0, 0, 5);
    const quiet = () => {};
    const first = await runBackup({ env, now: () => time, version: '2.5.0', log: quiet, platformNamespaces: [platform] });
    assert.equal(first.status, 'ok', JSON.stringify(first.errors));
    assert.deepEqual(first.databases.map(database => database.name), ['platform', 'team-' + workspaceId]);
    assert.equal(first.databases[0].rows.records[platform], 450);
    assert.equal(first.databases[0].rows.store_meta[platform], 2, 'the workspace and the registry');
    assert.equal(first.databases[1].rows.records[team], 450);
    assert.deepEqual(first.databases[1].namespaces, [team]);
    assert.equal(first.files.count, 2);
    assert.equal(first.files.copied, 2);
    for (const [key, bytes] of s3.objects) assert.equal(bytes.includes(Buffer.from('Fictional Realty')), false, key + ' must be encrypted');

    time += 86_400_000;
    const second = await runBackup({ env: { ...env, SYLON_BACKUP_NAMESPACES: ' ' + platform + ', ' }, now: () => time, version: '2.5.0', log: quiet });
    assert.equal(second.files.copied, 0, 'files already in the backup are not copied again');
    const storage = backupStorage(backupStorageSettings(env));
    assert.deepEqual((await listBackups(storage)).map(run => [run.id, run.complete]), [[first.id, true], [second.id, true]]);
    assert.equal((await readManifest(storage, second.id)).environment, 'test');

    // Damage both databases and the bucket, then restore.
    await pool.query('DELETE FROM sylon_private.records WHERE namespace=$1 AND id LIKE $2', [platform, 'id-1%']);
    await pool.query("UPDATE sylon_private.records SET value='{\"title\":\"wrong\"}' WHERE namespace=$1", [team]);
    await pool.query('INSERT INTO sylon_private.records(namespace,name,collection,id,position,value) VALUES($1,$2,$3,$4,$5,$6)', [team, 'pilot/workspace', 'listings', 'stray', 1, {}]);
    files.objects.delete(platform + '/pilot/workspaces/' + workspaceId + '/photos/one');

    const lines = [];
    const preview = await restoreDatabase({ env, id: second.id, connectionString: databaseURL, log: line => lines.push(line) });
    assert.equal(preview.applied, false);
    assert.match(lines.join('\n'), /records: 339 rows now, 450 in the backup/);
    assert.notDeepEqual(await rows(platform), before.platform);
    await restoreDatabase({ env, id: second.id, connectionString: databaseURL, apply: true, log: quiet });
    await restoreDatabase({ env, id: second.id, source: 'team-' + workspaceId, connectionString: databaseURL, apply: true, log: quiet });
    const after = { platform: await rows(platform), team: await rows(team) };
    // The registry row (connections) was in the platform backup and comes back too.
    assert.deepEqual(after, before);
    assert.ok(after.team.blobs[0].content.equals(photo));

    assert.deepEqual(await restoreFiles({ env, id: second.id, log: quiet }), { copied: 0, missing: 1 });
    assert.deepEqual(await restoreFiles({ env, id: second.id, apply: true, log: quiet }), { copied: 1, missing: 1 });
    assert.equal(files.objects.get(platform + '/pilot/workspaces/' + workspaceId + '/photos/one').length, 2000);

    // Old runs go after the retention period (newest three kept), with files no kept run lists.
    files.objects.delete(platform + '/pilot/workspaces/' + workspaceId + '/documents/two');
    const daily = [];
    for (let day = 0; day < 3; day++) { time += 86_400_000; daily.push((await runBackup({ env, now: () => time, log: quiet, platformNamespaces: [platform] })).id); }
    assert.equal(s3.objects.has('files/' + platform + '/pilot/workspaces/' + workspaceId + '/documents/two'), true, 'kept while a recent run lists it');
    time += 40 * 86_400_000;
    const late = await runBackup({ env, now: () => time, log: quiet, platformNamespaces: [platform] });
    assert.deepEqual(late.pruned.runs, [first.id, second.id, daily[0]]);
    assert.deepEqual((await listBackups(storage)).map(run => run.id), [daily[1], daily[2], late.id]);
    assert.equal(late.pruned.files, 1, 'the deleted PDF goes once no kept run lists it');
    assert.equal(s3.objects.has('files/' + platform + '/pilot/workspaces/' + workspaceId + '/photos/one'), true);
  } finally {
    for (const table of ['records', 'store_meta', 'blobs', 'state']) await pool.query(`DELETE FROM sylon_private.${table} WHERE namespace = ANY($1)`, [[platform, team]]).catch(() => {});
    await pool.end();
    await s3.close();
    await files.close();
  }
});

test('a photo is uploaded once, restores from a later night, and stays while any kept backup needs it', { skip: !databaseURL, timeout: 120000 }, async () => {
  const s3 = await fakeS3();
  const namespace = 'bkb_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const env = { ...settingsEnv(s3.endpoint), DATABASE_URL: databaseURL, SYLON_DATABASE_NAMESPACE: namespace, SYLON_ENVIRONMENT: 'test' };
  const pool = new pg.Pool({ connectionString: databaseURL });
  const add = (name, content) => pool.query('INSERT INTO sylon_private.blobs(namespace,name,content) VALUES($1,$2,$3)', [namespace, name, content]);
  const remove = name => pool.query('DELETE FROM sylon_private.blobs WHERE namespace=$1 AND name=$2', [namespace, name]);
  const photos = async () => (await pool.query('SELECT name,content FROM sylon_private.blobs WHERE namespace=$1 ORDER BY name', [namespace])).rows;
  const stored = () => [...s3.objects.keys()].filter(key => key.startsWith('blobs/'));
  const uploaded = () => [...s3.objects.values()].reduce((sum, bytes) => sum + bytes.length, 0);
  try {
    const client = await pool.connect();
    try { await prepareSchema(client); } finally { client.release(); }
    const shared = randomBytes(400_000);
    await add('photos/front', shared); await add('photos/same-again', shared); await add('photos/garden', randomBytes(200_000)); await add('documents/empty', Buffer.alloc(0));
    const before = await photos();
    const day = 86_400_000, quiet = () => {};
    let time = Date.UTC(2026, 11, 1);
    const run = () => runBackup({ env, now: () => time, log: quiet, platformNamespaces: [namespace] });
    const restore = async id => {
      await pool.query('DELETE FROM sylon_private.blobs WHERE namespace=$1', [namespace]);
      await restoreDatabase({ env, id, connectionString: databaseURL, apply: true, log: quiet });
      assert.deepEqual(await photos(), before);
    };
    await run();
    assert.equal(stored().length, 3, 'the same picture twice is stored once');
    const afterFirst = uploaded();
    time += day;
    const second = await run();
    assert.ok(uploaded() - afterFirst < 20_000, 'the second night sends no photo again');
    await restore(second.id);

    // A missing or damaged photo stops the restore and leaves the database as it was.
    const object = stored().sort((a, b) => s3.objects.get(b).length - s3.objects.get(a).length)[0], sealed = s3.objects.get(object);
    for (const [broken, message] of [[undefined, /missing from the bucket/], [Buffer.from(sealed).fill(0, 30, 40), /could not be decrypted/]]) {
      if (broken) s3.objects.set(object, broken); else s3.objects.delete(object);
      await assert.rejects(restoreDatabase({ env, id: second.id, connectionString: databaseURL, apply: true, log: quiet }), message);
      assert.deepEqual(await photos(), before);
      s3.objects.set(object, sealed);
    }
    // A copy cut short is uploaded again the next night.
    s3.objects.set(object, sealed.subarray(0, 100));
    time += day; await run();
    assert.equal(s3.objects.get(object).length, sealed.length);

    // A removed photo stays while a kept run names it, then goes. A new month and a changed key upload afresh.
    await remove('photos/garden');
    for (let index = 0; index < 2; index++) { time += day; await run(); }
    assert.equal(stored().length, 3);
    time = Date.UTC(2027, 1, 1);
    const later = await run();
    for (let index = 0; index < 2; index++) { time += day; await run(); }
    assert.equal(stored().length, 2, 'only what the kept runs name');
    assert.ok(later.databases[0].blobs.every(key => key.includes('/2027-02/')));
    // Another server's run, still going, may have just uploaded a photo that no finished run names yet.
    const unnamed = month => 'blobs/' + '0'.repeat(16) + '/' + month + '/' + 'f'.repeat(64);
    for (const month of ['2027-01', '2027-02']) s3.objects.set(unnamed(month), Buffer.alloc(1));
    time += day; await run();
    assert.deepEqual(['2027-01', '2027-02'].map(month => s3.objects.has(unnamed(month))), [false, true]);
    s3.objects.delete(unnamed('2027-02'));
    env.SYLON_BACKUP_ENCRYPTION_KEY = randomBytes(32).toString('base64url');
    time += day;
    const rekeyed = await runBackup({ env: { ...env, SYLON_BACKUP_KEEP_DAYS: '365' }, now: () => time, log: quiet, platformNamespaces: [namespace] }).catch(error => error);
    assert.ok(!(rekeyed instanceof Error), rekeyed.message);
    assert.ok(rekeyed.databases[0].blobs.every(key => !later.databases[0].blobs.includes(key)));
  } finally {
    await pool.query('DELETE FROM sylon_private.blobs WHERE namespace=$1', [namespace]);
    await pool.end();
    await s3.close();
  }
});

test('a closed agency is not backed up again and its copies expire with their runs', { skip: !databaseURL, timeout: 120000 }, async () => {
  const s3 = await fakeS3();
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const platform = 'bkc_' + suffix;
  const workspaceId = randomUUID();
  const team = 'team_' + workspaceId.replaceAll('-', '');
  const secret = randomBytes(32).toString('base64url');
  const env = { ...settingsEnv(s3.endpoint), DATABASE_URL: databaseURL, SYLON_DATABASE_NAMESPACE: platform, SYLON_SECRET_KEY: secret, SYLON_ENVIRONMENT: 'test' };
  const pool = new pg.Pool({ connectionString: databaseURL });
  try {
    const client = await pool.connect();
    try { await prepareSchema(client); } finally { client.release(); }
    await pool.query('INSERT INTO sylon_private.records(namespace,name,collection,id,position,value) VALUES($1,$2,$3,$4,1,$5)', [team, 'pilot/workspace', 'contacts', 'one', {}]);
    // The connection is still saved, as if the server had stopped before erasing it.
    const registry = splitState({ connections: [{ workspaceId, secret: secretBox(secret).seal(databaseURL, 'database/' + workspaceId) }] });
    await pool.query('INSERT INTO sylon_private.store_meta(namespace,name,value,version) VALUES($1,$2,$3,1)', [platform, 'pilot/onboarding', registry.meta]);
    const day = 86_400_000, quiet = () => {};
    let time = Date.UTC(2026, 11, 1);
    const run = () => runBackup({ env, now: () => time, log: quiet, platformNamespaces: [platform] });
    const open = await run();
    assert.ok(open.databases.some(database => database.name === 'team-' + workspaceId));

    const accounts = splitState({ accounts: [], sessions: [], invites: [], agencies: [], closedAgencies: [{ id: workspaceId, closedAt: new Date(time).toISOString() }] });
    await pool.query('INSERT INTO sylon_private.store_meta(namespace,name,value,version) VALUES($1,$2,$3,1)', [platform, 'pilot/accounts', accounts.meta]);
    for (const [collection, items] of accounts.rows) for (const item of items) {
      await pool.query('INSERT INTO sylon_private.records(namespace,name,collection,id,position,value) VALUES($1,$2,$3,$4,1,$5)', [platform, 'pilot/accounts', collection, item.id, item]);
    }
    for (const offset of [1, 2, 31]) {
      time = Date.UTC(2026, 11, 1) + offset * day;
      const manifest = await run();
      assert.equal(manifest.status, 'ok');
      assert.deepEqual(manifest.databases.map(database => database.name), ['platform']);
    }
    // Thirty days on, the run from before it closed is gone, and with it the only copy of the agency's records.
    assert.ok(![...s3.objects.keys()].some(key => key.includes('team-' + workspaceId)));
  } finally {
    await pool.query('DELETE FROM sylon_private.records WHERE namespace=ANY($1)', [[platform, team]]);
    await pool.query('DELETE FROM sylon_private.store_meta WHERE namespace=$1', [platform]);
    await pool.end();
    await s3.close();
  }
});
