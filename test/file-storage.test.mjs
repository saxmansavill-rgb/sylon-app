import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { blobLink, readBlob, removeBlob, writeBlob } from '../src/blob-storage.mjs';
import { fileStorageSettings, supabaseFileStorage } from '../src/object-storage.mjs';
import { initializeDatabase } from '../src/postgres-storage.mjs';

const key = 'fictional-service-role-key-for-tests';

// A stand-in for the Supabase Storage REST API: buckets, objects, deletes and signed links.
async function fakeStorage({ publicBucket = false, missingAs = 404 } = {}) {
  const buckets = new Map(publicBucket ? [['sylon-files', { id: 'sylon-files', public: true }]] : []);
  const objects = new Map();
  const calls = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(request.url, 'http://storage.test');
    calls.push(request.method + ' ' + url.pathname);
    const send = (status, value, type = 'application/json') => {
      response.writeHead(status, { 'Content-Type': type });
      response.end(type === 'application/json' ? JSON.stringify(value) : value);
    };
    const missing = () => missingAs === 404 ? send(404, { statusCode: '404', error: 'not_found', message: 'Object not found' })
      : send(400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
    if (url.pathname.startsWith('/storage/v1/object/public/') || url.pathname.startsWith('/storage/v1/object/sign/') && request.method === 'GET') {
      const token = url.searchParams.get('token');
      const name = decodeURIComponent(url.pathname.slice('/storage/v1/object/sign/sylon-files/'.length));
      if (token !== 'signed:' + name || !objects.has(name)) return missing();
      return send(200, objects.get(name).bytes, objects.get(name).type);
    }
    if (request.headers.authorization !== 'Bearer ' + key || request.headers.apikey !== key) return send(403, { error: 'Unauthorized' });
    let match;
    if ((match = url.pathname.match(/^\/storage\/v1\/bucket\/([^/]+)$/)) && request.method === 'GET') {
      return buckets.has(match[1]) ? send(200, buckets.get(match[1])) : send(400, { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' });
    }
    if (url.pathname === '/storage/v1/bucket' && request.method === 'POST') {
      const { id, public: open } = JSON.parse(body);
      buckets.set(id, { id, public: open });
      return send(200, { name: id });
    }
    if ((match = url.pathname.match(/^\/storage\/v1\/object\/sign\/sylon-files\/(.+)$/)) && request.method === 'POST') {
      const name = decodeURIComponent(match[1]);
      if (!objects.has(name)) return missing();
      assert.equal(JSON.parse(body).expiresIn, 3600);
      return send(200, { signedURL: '/object/sign/sylon-files/' + match[1] + '?token=' + encodeURIComponent('signed:' + name) });
    }
    if (url.pathname === '/storage/v1/object/sylon-files' && request.method === 'DELETE') {
      const { prefixes } = JSON.parse(body);
      const removed = prefixes.filter(name => objects.delete(name));
      return send(200, removed.map(name => ({ name })));
    }
    if ((match = url.pathname.match(/^\/storage\/v1\/object\/sylon-files\/(.+)$/))) {
      const name = decodeURIComponent(match[1]);
      if (request.method === 'POST') {
        if (objects.has(name) && request.headers['x-upsert'] !== 'true') return send(400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
        objects.set(name, { bytes: body, type: request.headers['content-type'] });
        return send(200, { Key: 'sylon-files/' + name });
      }
      if (request.method === 'GET') return objects.has(name) ? send(200, objects.get(name).bytes, objects.get(name).type) : missing();
    }
    send(400, { error: 'Unexpected request ' + request.method + ' ' + url.pathname });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  return { origin, buckets, objects, calls, close: () => new Promise(resolve => server.close(resolve)) };
}

test('file storage settings are all-or-nothing, https and a private bucket name', () => {
  assert.equal(fileStorageSettings({}), null);
  assert.throws(() => fileStorageSettings({ SYLON_FILE_STORAGE_URL: 'https://project.supabase.co' }), /both/);
  assert.throws(() => fileStorageSettings({ SYLON_FILE_STORAGE_URL: 'http://project.supabase.co', SYLON_FILE_STORAGE_KEY: key }), /project URL/);
  assert.throws(() => fileStorageSettings({ SYLON_FILE_STORAGE_URL: 'https://project.supabase.co/storage/v1', SYLON_FILE_STORAGE_KEY: key }), /project URL/);
  assert.throws(() => fileStorageSettings({ SYLON_FILE_STORAGE_URL: 'https://project.supabase.co', SYLON_FILE_STORAGE_KEY: key, SYLON_FILE_STORAGE_BUCKET: 'Bad Name' }), /bucket/);
  assert.throws(() => fileStorageSettings({ SYLON_FILE_STORAGE_URL: 'https://project.supabase.co', SYLON_FILE_STORAGE_KEY: 'short' }), /secret/);
  assert.deepEqual(fileStorageSettings({ SYLON_FILE_STORAGE_URL: 'https://project.supabase.co/', SYLON_FILE_STORAGE_KEY: key }),
    { origin: 'https://project.supabase.co', key, bucket: 'sylon-files' });
  assert.throws(() => fileStorageSettings({ SYLON_FILE_STORAGE_URL: 'http://127.0.0.1:9', SYLON_FILE_STORAGE_KEY: key }), /project URL/);
  assert.equal(fileStorageSettings({ SYLON_FILE_STORAGE_URL: 'http://127.0.0.1:9', SYLON_FILE_STORAGE_KEY: key, SYLON_DATABASE_LOCAL_TEST: '1' }).origin, 'http://127.0.0.1:9');
});

test('the Supabase Storage client saves, reads, signs and deletes files in a private bucket', async () => {
  for (const missingAs of [404, 400]) {
    const storage = await fakeStorage({ missingAs });
    try {
      let clock = 0;
      const files = supabaseFileStorage({ origin: storage.origin, key, bucket: 'sylon-files' }, { now: () => clock });
      await files.prepare();
      assert.deepEqual(storage.buckets.get('sylon-files'), { id: 'sylon-files', public: false }, 'a missing bucket is created private');
      await files.prepare();
      const name = 'sylon/workspaces/fixture/photos/' + randomUUID();
      await files.put(name, Buffer.from('fictional image'), 'image/png');
      assert.equal(storage.objects.get(name).type, 'image/png');
      await assert.rejects(files.put(name, Buffer.from('again'), 'image/png'), /could not save/);
      assert.equal(String(await files.get(name)), 'fictional image');

      const link = await files.link(name);
      assert.ok(link.startsWith(storage.origin + '/storage/v1/object/sign/sylon-files/sylon/workspaces/fixture/photos/'));
      assert.equal(String(Buffer.from(await (await fetch(link)).arrayBuffer())), 'fictional image', 'the signed link needs no key');
      const signs = storage.calls.filter(call => call.startsWith('POST /storage/v1/object/sign/')).length;
      assert.equal(await files.link(name), link, 'a link is reused while it has time left');
      clock += 3001 * 1000;
      await files.link(name);
      assert.equal(storage.calls.filter(call => call.startsWith('POST /storage/v1/object/sign/')).length, signs + 1);
      assert.equal(new URL(await files.link(name, { download: 'Offer to purchase.pdf' })).searchParams.get('download'), 'Offer to purchase.pdf');

      await files.remove(name);
      assert.equal(storage.objects.has(name), false);
      await files.remove(name);
      await assert.rejects(files.get(name), error => error.code === 'ENOENT');
      await assert.rejects(files.link(name), error => error.code === 'ENOENT');
    } finally { await storage.close(); }
  }
});

test('file storage refuses a public bucket and a wrong key', async () => {
  const open = await fakeStorage({ publicBucket: true });
  try {
    await assert.rejects(supabaseFileStorage({ origin: open.origin, key, bucket: 'sylon-files' }).prepare(), /public/);
    await assert.rejects(supabaseFileStorage({ origin: open.origin, key: 'another-fictional-key-value', bucket: 'sylon-files' }).prepare(), /\(403\)/);
  } finally { await open.close(); }
});

const url = process.env.SYLON_TEST_DATABASE_URL;
// A remote database (such as staging, about 170 ms a query from South Africa) needs far longer than a local one.
const remoteDatabase = !!url && !/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
test('hosted files go to file storage; files saved in the database before still read', { skip: !url }, async () => {
  const storage = await fakeStorage();
  const namespace = 'files_' + randomUUID().replaceAll('-', '');
  const directory = '/tmp/sylon-files-' + namespace;
  const database = await initializeDatabase({ directory, connectionString: url, namespace, insecureLocal: true });
  try {
    const before = randomUUID();
    await writeBlob(directory + '/photos', before, Buffer.from('saved before storage'), 'image/png');
    assert.equal(await blobLink(directory + '/photos', before), null, 'no file storage yet');

    database.files = supabaseFileStorage({ origin: storage.origin, key, bucket: 'sylon-files' });
    await database.files.prepare();
    const after = randomUUID();
    await writeBlob(directory + '/photos', after, Buffer.from('saved in storage'), 'image/jpeg');
    const object = namespace + '/photos/' + after;
    assert.equal(storage.objects.get(object).type, 'image/jpeg');
    assert.equal((await database.query('SELECT count(*)::int AS count FROM sylon_private.blobs WHERE namespace=$1', [namespace])).rows[0].count, 1,
      'only the earlier file is in the database');
    assert.equal(String(await readBlob(directory + '/photos', after)), 'saved in storage');
    assert.equal(String(await readBlob(directory + '/photos', before)), 'saved before storage', 'earlier files fall back to the database');
    assert.ok((await blobLink(directory + '/photos', after)).includes('/object/sign/sylon-files/' + namespace + '/photos/'));
    assert.equal(await blobLink(directory + '/photos', before), null, 'the server sends earlier files itself');

    await removeBlob(directory + '/photos', after);
    await removeBlob(directory + '/photos', before);
    assert.equal(storage.objects.size, 0);
    await assert.rejects(readBlob(directory + '/photos', before), error => error.code === 'ENOENT');
  } finally {
    await database.query('DELETE FROM sylon_private.blobs WHERE namespace=$1', [namespace]).catch(() => {});
    await database.close();
    await storage.close();
  }
});

test('the move script copies database files into file storage, checks them and can remove the database copies', { skip: !url }, async () => {
  const { spawn } = await import('node:child_process');
  const storage = await fakeStorage();
  const namespace = 'move_' + randomUUID().replaceAll('-', '');
  const directory = '/tmp/sylon-move-' + namespace;
  const database = await initializeDatabase({ directory, connectionString: url, namespace, insecureLocal: true });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const run = async (...flags) => {
    const child = spawn(process.execPath, ['scripts/move-files-to-storage.mjs', ...flags], {
      env: { ...process.env, DATABASE_URL: url, SYLON_DATABASE_NAMESPACE: namespace, SYLON_DATABASE_LOCAL_TEST: '1',
        SYLON_FILE_STORAGE_URL: storage.origin, SYLON_FILE_STORAGE_KEY: key }, stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const [code] = await once(child, 'exit');
    return { code, output };
  };
  try {
    await writeBlob(directory + '/photos', ids[0], Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    await writeBlob(directory + '/photos', ids[1], Buffer.from([0xff, 0xd8, 0xff, 4, 5]));
    await writeBlob(directory + '/documents', ids[2], Buffer.from('%PDF-1.4\nfictional'));
    const first = await run();
    assert.equal(first.code, 0, first.output);
    assert.match(first.output, /copied\s*│\s*3/);
    assert.deepEqual([...storage.objects.keys()].sort(), [namespace + '/documents/' + ids[2], namespace + '/photos/' + ids[0], namespace + '/photos/' + ids[1]].sort());
    assert.deepEqual([...storage.objects.values()].map(row => row.type).sort(), ['application/pdf', 'image/jpeg', 'image/png']);
    const blobs = async () => (await database.query('SELECT count(*)::int AS count FROM sylon_private.blobs WHERE namespace=$1', [namespace])).rows[0].count;
    assert.equal(await blobs(), 3, 'database copies are kept by default');
    const again = await run('--delete-copied');
    assert.equal(again.code, 0, again.output);
    assert.match(again.output, /alreadyInStorage\s*│\s*3/);
    assert.equal(await blobs(), 0);
    database.files = supabaseFileStorage({ origin: storage.origin, key, bucket: 'sylon-files' });
    assert.equal(String(await readBlob(directory + '/documents', ids[2])), '%PDF-1.4\nfictional');
  } finally {
    await database.query('DELETE FROM sylon_private.blobs WHERE namespace=$1', [namespace]).catch(() => {});
    await database.close();
    await storage.close();
  }
});

test('a hosted server with file storage sends photos by signed link and PDFs from storage itself', { skip: !url, timeout: remoteDatabase ? 300000 : 25000 }, async () => {
  const { spawn } = await import('node:child_process');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createInterface } = await import('node:readline');
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url });
  const storage = await fakeStorage();
  const namespace = 'served_' + randomUUID().replaceAll('-', '');
  const directory = await mkdtemp(join(tmpdir(), 'sylon-files-http-'));
  const child = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_MODE: 'pilot', SYLON_PUBLIC_ORIGIN: '', SYLON_DATA_DIR: directory,
    DATABASE_URL: url, SYLON_DATABASE_NAMESPACE: namespace, SYLON_DATABASE_LOCAL_TEST: '1', SYLON_PILOT_ADMIN_TOKEN: 'test-operator-code-that-is-long-enough',
    SYLON_SECRET_KEY: 'test-encryption-key-that-is-long-enough', SYLON_FILE_STORAGE_URL: storage.origin, SYLON_FILE_STORAGE_KEY: key }, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  try {
    const address = await Promise.race([once(createInterface({ input: child.stdout }), 'line').then(([line]) => line.split(' · ')[1]),
      once(child, 'exit').then(([code]) => { throw new Error('Server startup ' + code + ': ' + errors); })]);
    const call = async (path, method = 'GET', body, headers = {}, expected = 200) => {
      const response = await fetch(address + '/api/' + path, { method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
      assert.equal(response.status, expected, await response.clone().text());
      return response;
    };
    const boot = await call('setup', 'POST', { email: 'owner@example.test', name: 'Owner', agencyName: 'Fictional agency', password: 'Fictional password123' },
      { Authorization: 'Bearer test-operator-code-that-is-long-enough' }, 201);
    assert.match(boot.headers.get('content-security-policy'), new RegExp("img-src 'self' blob: " + storage.origin.replaceAll('.', '\.') + ';'));
    const owner = { Cookie: boot.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': (await boot.json()).workspace.id };
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6N2sAAAAASUVORK5CYII=', 'base64');
    const listing = (await (await call('listings', 'POST', { title: 'Stored photo', area: 'Cape Town', price: 1, status: 'Active',
      photo: { contentType: 'image/png', dataBase64: png.toString('base64') } }, owner, 201)).json()).record;
    assert.equal(storage.objects.size, 1);
    const photo = await fetch(address + listing.photo.url, { headers: owner, redirect: 'manual' });
    assert.equal(photo.status, 302);
    assert.equal(photo.headers.get('cache-control'), 'private, max-age=600');
    assert.deepEqual(Buffer.from(await (await fetch(photo.headers.get('location'))).arrayBuffer()), png);
    assert.equal((await fetch(address + listing.photo.url, { redirect: 'manual' })).status !== 302, true, 'signed-out requests get no link');

    const person = await (await call('people', 'POST', { name: 'PDF contact' }, owner, 201)).json();
    const deal = await (await call('deals', 'POST', { title: 'Stored PDF deal', contactId: person.id }, owner)).json();
    const pdf = Buffer.from('%PDF-1.4\nFictional stored file\n%%EOF');
    const uploaded = await (await call('deals/' + deal.id + '/documents', 'POST', { name: 'Offer to purchase.pdf', content: pdf.toString('base64') }, owner, 201)).json();
    assert.equal(storage.objects.size, 2);
    const download = await call('deals/' + deal.id + '/documents/' + uploaded.document.id, 'GET', undefined, owner, 200);
    assert.match(download.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''Offer%20to%20purchase\.pdf$/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM sylon_private.blobs WHERE namespace=$1', [namespace])).rows[0].count, 0);
  } finally {
    const stopped = once(child, 'exit');
    child.kill('SIGTERM');
    await stopped;
    for (const table of ['blobs', 'state', 'store_meta', 'records']) await pool.query('DELETE FROM sylon_private.' + table + ' WHERE namespace=$1', [namespace]).catch(() => {});
    await pool.end();
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});
