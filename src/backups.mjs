import { fork } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import pg from 'pg';
import { backupStorage, backupStorageSettings } from './backup-storage.mjs';
import { fileStorageSettings, supabaseFileStorage } from './object-storage.mjs';
import { secretBox } from './onboarding-secrets.mjs';
import { postgresOptions, prepareSchema } from './postgres-storage.mjs';
import { joinState } from './record-layout.mjs';

// Nightly encrypted backups of the hosted pilot. Each run writes, under backups/<id>/ in the backup bucket:
//   platform.sylonbk     every row of sylon_private in the platform database (DATABASE_URL)
//   team-<id>.sylonbk    each connected team database's rows for that team's namespace
//   manifest.json        written last: row counts, checksums and the file list (no personal data)
// keeps the photos and PDFs held inside a database once each, not once a night, as blobs/<key>/<month>/<sha256>,
// and copies each new object of the platform file bucket to files/<name>, encrypted. Archives are gzip'd NDJSON
// sealed with AES-256-GCM under a key derived from SYLON_BACKUP_ENCRYPTION_KEY. Runs older than
// SYLON_BACKUP_KEEP_DAYS (30) are deleted, except the newest three; files no kept run lists are deleted with them.

const magic = Buffer.from('SYLONBK1');
const tables = ['migrations', 'state', 'store_meta', 'records', 'blobs'];
const namespacePattern = /^[a-zA-Z0-9_-]{1,64}$/;
// A stored photo's path names the key that sealed it, so a changed key never reuses what it cannot open, and the month,
// so each photo is uploaded afresh every month and a damaged copy does not spoil every backup from then on.
const blobPattern = /^blobs\/[0-9a-f]{16}\/\d{4}-\d{2}\/([0-9a-f]{64})$/;
const blobPrefix = (key, time) => `blobs/${createHash('sha256').update(key).digest('hex').slice(0, 16)}/${new Date(time).toISOString().slice(0, 7)}/`;
const sealedOverhead = magic.length + 12 + 16;
export const backupSchedule = '0 0 * * *'; // 00:00 UTC = 02:00 in South Africa
export const monitorSlug = 'nightly-backup';

const archiveKey = secret => Buffer.from(hkdfSync('sha256', secret, 'sylon-backup', 'archive-v1', 32));

function sealer(key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(magic);
  let started = false;
  const head = () => { if (!started) { started = true; return Buffer.concat([magic, iv]); } return Buffer.alloc(0); };
  return new Transform({
    transform(chunk, encoding, done) { done(null, Buffer.concat([head(), cipher.update(chunk)])); },
    flush(done) { done(null, Buffer.concat([head(), cipher.final(), cipher.getAuthTag()])); }
  });
}
export function sealBuffer(key, bytes) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(magic);
  return Buffer.concat([magic, iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}
function decipherOf(key, header, tag) {
  if (header.length !== 20 || !header.subarray(0, 8).equals(magic)) throw new Error('This is not a Sylon backup file.');
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(8, 20));
  decipher.setAAD(magic);
  decipher.setAuthTag(tag);
  return decipher;
}
export function openBuffer(key, sealed) {
  if (sealed.length < 36) throw new Error('This is not a Sylon backup file.');
  const decipher = decipherOf(key, sealed.subarray(0, 20), sealed.subarray(sealed.length - 16));
  try { return Buffer.concat([decipher.update(sealed.subarray(20, sealed.length - 16)), decipher.final()]); }
  catch { throw new Error('The backup could not be decrypted. Check SYLON_BACKUP_ENCRYPTION_KEY.'); }
}
async function openFileStream(key, file) {
  const { size } = await stat(file);
  if (size < 36) throw new Error('This is not a Sylon backup file.');
  const handle = await open(file, 'r');
  const header = Buffer.alloc(20), tag = Buffer.alloc(16);
  try { await handle.read(header, 0, 20, 0); await handle.read(tag, 0, 16, size - 16); } finally { await handle.close(); }
  return createReadStream(file, { start: 20, end: size - 17 }).pipe(decipherOf(key, header, tag)).pipe(createGunzip());
}
function hashing() {
  const hash = createHash('sha256');
  let bytes = 0;
  const stream = new Transform({ transform(chunk, encoding, done) { hash.update(chunk); bytes += chunk.length; done(null, chunk); } });
  return { stream, result: () => ({ sha256: hash.digest('hex'), bytes }) };
}
async function fileHash(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function connect(connectionString, env) {
  const client = new pg.Client({ ...postgresOptions(connectionString, { insecureLocal: env.SYLON_DATABASE_LOCAL_TEST === '1' }), connectionTimeoutMillis: 15_000 });
  client.on('error', () => {});
  await client.connect();
  return client;
}
const namespaceList = text => { const names = String(text ?? '').split(',').map(name => name.trim()).filter(Boolean); return names.length ? names : null; };
const literalList = namespaces => namespaces.map(namespace => {
  if (!namespacePattern.test(namespace)) throw new Error('Invalid namespace in backup.');
  return "'" + namespace + "'";
}).join(',');

// Streams one consistent snapshot of sylon_private (only the given namespaces, or all) into an encrypted archive.
// Photos and PDFs go to the bucket on their own (only those not there yet) and the archive names them.
async function exportDatabase({ client, file, key, source, namespaces, version, storage, stored, prefix }) {
  const counts = {};
  const found = new Set();
  const blobs = new Set();
  const scoped = table => table !== 'migrations' && namespaces ? ` WHERE namespace IN (${literalList(namespaces)})` : '';
  async function keepBlob(row) {
    const object = prefix + row.sha256;
    // A copy of the wrong size is replaced.
    if (stored.get(object) !== row.size + sealedOverhead) {
      const { rows } = await client.query('SELECT content FROM sylon_private.blobs WHERE namespace=$1 AND name=$2', [row.namespace, row.name]);
      await storage.putBuffer(object, sealBuffer(key, rows[0].content));
      stored.set(object, row.size + sealedOverhead);
    }
    blobs.add(object);
    return object;
  }
  async function* lines() {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const present = new Set((await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema='sylon_private'")).rows.map(row => row.table_name));
      // Every table at once and always in this order, so a backup and a starting server never wait for each other.
      const reading = tables.filter(name => present.has(name)).map(name => 'sylon_private.' + name);
      if (reading.length) await client.query('LOCK TABLE ' + reading.join(', ') + ' IN ACCESS SHARE MODE');
      // Format 2 names its photos instead of holding them; an archive without any stays as before.
      const named = present.has('blobs') && (await client.query(`SELECT 1 FROM sylon_private.blobs${scoped('blobs')} LIMIT 1`)).rowCount > 0;
      yield JSON.stringify({ kind: 'sylon-database-backup', format: named ? 2 : 1, source, version, createdAt: new Date().toISOString() }) + '\n';
      for (const table of tables.filter(name => present.has(name))) {
        const columns = table === 'blobs' ? "namespace, name, encode(sha256(content),'hex') AS sha256, octet_length(content) AS size" : '*';
        await client.query(`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT ${columns} FROM sylon_private.${table}${scoped(table)}`);
        while (true) {
          const { rows } = await client.query('FETCH 200 FROM backup_rows');
          if (!rows.length) break;
          for (let row of rows) {
            const bytes = [];
            let object;
            if (table === 'blobs') { object = await keepBlob(row); row = { namespace: row.namespace, name: row.name }; }
            for (const [column, value] of Object.entries(row)) if (Buffer.isBuffer(value)) { row[column] = value.toString('base64'); bytes.push(column); }
            if (row.namespace) found.add(row.namespace);
            const scope = row.namespace ?? '';
            counts[table] ??= {};
            counts[table][scope] = (counts[table][scope] ?? 0) + 1;
            yield JSON.stringify({ t: table, r: row, ...(bytes.length ? { b: bytes } : {}), ...(object ? { o: object } : {}) }) + '\n';
          }
        }
        await client.query('CLOSE backup_rows');
      }
    } finally { await client.query('ROLLBACK').catch(() => {}); }
  }
  const hash = hashing();
  await pipeline(Readable.from(lines()), createGzip(), sealer(key), hash.stream, createWriteStream(file));
  return { ...hash.result(), rows: counts, namespaces: namespaces ?? [...found].sort(), blobs: [...blobs].sort() };
}

// The platform registry holds each team's database URL, sealed with SYLON_SECRET_KEY (onboarding.mjs). It is read
// the way the server reads a store (record-layout.mjs): connection rows have no id, so they are usually kept inline
// in store_meta rather than as records. A registry not yet converted from 2.4 is read from sylon_private.state.
async function platformStore(client, namespace, name) {
  const meta = await client.query('SELECT value FROM sylon_private.store_meta WHERE namespace=$1 AND name=$2', [namespace, name]);
  if (!meta.rowCount) {
    const legacy = await client.query('SELECT value FROM sylon_private.state WHERE namespace=$1 AND name=$2', [namespace, name]);
    return legacy.rows[0]?.value ?? {};
  }
  const result = await client.query('SELECT collection,value FROM sylon_private.records WHERE namespace=$1 AND name=$2 ORDER BY collection,position,id', [namespace, name]);
  const rows = new Map();
  for (const row of result.rows) { if (!rows.has(row.collection)) rows.set(row.collection, []); rows.get(row.collection).push(row.value); }
  return joinState(meta.rows[0].value, rows);
}

async function teamDatabases(client, env) {
  const namespace = env.SYLON_DATABASE_NAMESPACE || 'sylon';
  const saved = (await platformStore(client, namespace, 'pilot/onboarding')).connections;
  // A closed agency is never read again, even if its saved connection has not been erased yet.
  const closed = new Set(((await platformStore(client, namespace, 'pilot/accounts')).closedAgencies ?? []).map(row => row.id));
  const connections = Array.isArray(saved) ? saved.filter(row => !closed.has(row.workspaceId)) : [];
  if (!connections.length) return [];
  const box = secretBox(env.SYLON_SECRET_KEY);
  if (!box.ready) throw new Error('SYLON_SECRET_KEY is needed to back up team databases.');
  return connections.filter(row => /^[0-9a-f-]{36}$/.test(row.workspaceId ?? '')).map(row => ({
    workspaceId: row.workspaceId, namespace: 'team_' + row.workspaceId.replaceAll('-', ''), connectionString: box.open(row.secret, 'database/' + row.workspaceId)
  }));
}

// A team's database URL from the platform registry (for restoring that team).
export async function teamDatabaseUrl(env, workspaceId) {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL (the platform database) is needed to find a team database.');
  const client = await connect(env.DATABASE_URL, env);
  try {
    const team = (await teamDatabases(client, env)).find(row => row.workspaceId === workspaceId);
    if (!team) throw new Error('No connected team database for workspace ' + workspaceId + '. Use --to-env to name the target.');
    return team.connectionString;
  } finally { await client.end().catch(() => {}); }
}

export const backupId = time => new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z').replaceAll(':', '-');

// platformNamespaces (or SYLON_BACKUP_NAMESPACES, comma-separated) limits the platform archive to some namespaces, for a
// database shared with other data such as staging or tests; default: every namespace in the platform database.
export async function runBackup({ env = process.env, log = console.log, now = () => Date.now(), version = '0',
  platformNamespaces = namespaceList(env.SYLON_BACKUP_NAMESPACES) } = {}) {
  const settings = backupStorageSettings(env);
  if (!settings) throw new Error('Backups are not configured (SYLON_BACKUP_* settings).');
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is needed to back up the platform database.');
  const storage = backupStorage(settings, { now });
  const key = archiveKey(settings.encryptionKey);
  const id = backupId(now());
  const started = now();
  const directory = await mkdtemp(join(tmpdir(), 'sylon-backup-'));
  const manifest = { kind: 'sylon-backup', format: 1, id, version, environment: env.SYLON_ENVIRONMENT || 'production', createdAt: new Date(started).toISOString(), databases: [], files: null, errors: [] };
  try {
    const kept = { storage, prefix: blobPrefix(key, started), stored: new Map((await storage.list('blobs/')).map(row => [row.key, row.size])) };
    const platform = await connect(env.DATABASE_URL, env);
    let teams = [];
    try {
      const file = join(directory, 'platform.sylonbk');
      const result = await exportDatabase({ client: platform, file, key, source: 'platform', namespaces: platformNamespaces, version, ...kept });
      await storage.putFile(`backups/${id}/platform.sylonbk`, { file, size: result.bytes, sha256: result.sha256 });
      manifest.databases.push({ name: 'platform', object: `backups/${id}/platform.sylonbk`, ...result });
      log(`Platform database: ${Object.values(result.rows).reduce((sum, rows) => sum + Object.values(rows).reduce((a, b) => a + b, 0), 0)} rows.`);
      teams = await teamDatabases(platform, env);
    } finally { await platform.end().catch(() => {}); }
    for (const team of teams) {
      const name = 'team-' + team.workspaceId;
      try {
        const client = await connect(team.connectionString, env);
        try {
          const file = join(directory, name + '.sylonbk');
          const result = await exportDatabase({ client, file, key, source: name, namespaces: [team.namespace], version, ...kept });
          await storage.putFile(`backups/${id}/${name}.sylonbk`, { file, size: result.bytes, sha256: result.sha256 });
          manifest.databases.push({ name, object: `backups/${id}/${name}.sylonbk`, ...result });
        } finally { await client.end().catch(() => {}); }
      } catch (error) {
        manifest.errors.push({ database: name, error: String(error.message).slice(0, 200) });
        log(`Team database ${team.workspaceId} could not be backed up: ${error.message}`);
      }
    }
    const fileSettings = fileStorageSettings(env);
    if (fileSettings) {
      try {
        const files = supabaseFileStorage(fileSettings);
        const objects = await files.list('');
        const stored = new Set((await storage.list('files/')).map(row => row.key.slice('files/'.length)));
        let copied = 0, bytes = 0;
        for (const object of objects) {
          bytes += object.size;
          if (stored.has(object.name)) continue;
          await storage.putBuffer('files/' + object.name, sealBuffer(key, await files.get(object.name)));
          copied += 1;
        }
        manifest.files = { bucket: fileSettings.bucket, count: objects.length, bytes, copied, objects: objects.map(object => object.name).sort() };
        log(`Files: ${objects.length} in the bucket, ${copied} new copied.`);
      } catch (error) {
        manifest.errors.push({ files: fileSettings.bucket, error: String(error.message).slice(0, 200) });
        log(`Files could not be backed up: ${error.message}`);
      }
    }
    manifest.finishedAt = new Date(now()).toISOString();
    manifest.status = manifest.errors.length ? 'partial' : 'ok';
    await storage.putBuffer(`backups/${id}/manifest.json`, Buffer.from(JSON.stringify(manifest, null, 1)), 'application/json');
    manifest.pruned = await prune({ storage, keepDays: settings.keepDays, now, keepId: id });
    return manifest;
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function listBackups(storage) {
  const keys = await storage.list('backups/');
  const runs = new Map();
  for (const { key, size } of keys) {
    const [, id, name] = key.split('/');
    if (!id || !name) continue;
    const run = runs.get(id) ?? { id, objects: [], bytes: 0, complete: false };
    run.objects.push(key); run.bytes += size;
    if (name === 'manifest.json') run.complete = true;
    runs.set(id, run);
  }
  return [...runs.values()].sort((a, b) => a.id.localeCompare(b.id));
}
export async function readManifest(storage, id) {
  if (!/^[0-9T-]+Z$/.test(id)) throw new Error('Choose a backup id from the list, such as 2026-12-10T00-00-05Z.');
  const manifest = JSON.parse((await storage.getBuffer(`backups/${id}/manifest.json`)).toString('utf8'));
  if (manifest.kind !== 'sylon-backup' || manifest.format !== 1) throw new Error('Unknown backup format.');
  return manifest;
}
const timeOf = id => Date.parse(id.replace(/T(\d\d)-(\d\d)-(\d\d)Z$/, 'T$1:$2:$3Z'));

async function prune({ storage, keepDays, now, keepId }) {
  const runs = await listBackups(storage);
  const complete = runs.filter(run => run.complete).map(run => run.id);
  const newest = new Set(complete.slice(-3));
  const cutoff = now() - keepDays * 86_400_000;
  const removed = [];
  for (const run of runs) {
    if (run.id === keepId || newest.has(run.id)) continue;
    const old = timeOf(run.id) < cutoff;
    const abandoned = !run.complete && timeOf(run.id) < now() - 2 * 86_400_000;
    if (!old && !abandoned) continue;
    // Manifest first: an interrupted delete leaves an unfinished run, which a later prune removes.
    for (const key of run.objects.sort((a, b) => b.endsWith('manifest.json') - a.endsWith('manifest.json'))) await storage.remove(key);
    removed.push(run.id);
  }
  const kept = complete.filter(id => !removed.includes(id));
  const referenced = new Set();
  for (const id of kept) {
    const manifest = await readManifest(storage, id);
    for (const name of manifest.files?.objects ?? []) referenced.add('files/' + name);
    for (const database of manifest.databases) for (const object of database.blobs ?? []) referenced.add(object);
  }
  let files = 0, blobs = 0;
  if (kept.length) {
    for (const { key } of await storage.list('files/')) {
      if (referenced.has(key)) continue;
      await storage.remove(key); files += 1;
    }
    // This month's stay even when nothing names them yet: another run may be about to (two servers during a deploy).
    const month = new Date(now()).toISOString().slice(0, 7);
    for (const { key } of await storage.list('blobs/')) {
      if (referenced.has(key) || key.split('/')[2] >= month) continue;
      await storage.remove(key); blobs += 1;
    }
  }
  return { runs: removed, files, blobs };
}

// A photo or PDF an archive names. It must be exactly what was backed up, or nothing is restored.
async function storedBlob(storage, key, object) {
  const wanted = String(object).match(blobPattern)?.[1];
  if (!wanted) throw new Error('The archive names a file that is not a Sylon backup file.');
  const sealed = await storage.getBuffer(object).catch(error => {
    throw error.code === 'ENOENT' ? new Error('A photo or PDF of this backup is missing from the bucket (' + object + '). Nothing was changed.') : error;
  });
  const bytes = openBuffer(key, sealed);
  if (createHash('sha256').update(bytes).digest('hex') !== wanted) throw new Error('A photo or PDF of this backup is damaged (' + object + '). Nothing was changed.');
  return bytes;
}

// Restores one database archive of a backup into connectionString. Rows of the archive's namespaces are replaced
// in one transaction and checked against the manifest's counts before it commits. Without apply it only reports.
export async function restoreDatabase({ env = process.env, id, source = 'platform', connectionString, apply = false, log = console.log }) {
  const settings = backupStorageSettings(env);
  if (!settings) throw new Error('Backups are not configured (SYLON_BACKUP_* settings).');
  const storage = backupStorage(settings);
  const key = archiveKey(settings.encryptionKey);
  const manifest = await readManifest(storage, id);
  const entry = manifest.databases.find(database => database.name === source);
  if (!entry) throw new Error(`Backup ${id} has no ${source} database. It has: ${manifest.databases.map(database => database.name).join(', ')}.`);
  const directory = await mkdtemp(join(tmpdir(), 'sylon-restore-'));
  const client = await connect(connectionString, env);
  const locks = [];
  try {
    const file = join(directory, 'archive.sylonbk');
    await storage.getFile(entry.object, file);
    if (await fileHash(file) !== entry.sha256) throw new Error('The downloaded archive does not match its checksum.');
    const namespaces = entry.namespaces;
    const expected = name => Object.values(entry.rows[name] ?? {}).reduce((a, b) => a + b, 0);
    const current = {};
    const present = new Set((await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema='sylon_private'")).rows.map(row => row.table_name));
    for (const table of tables.filter(name => name !== 'migrations' && present.has(name))) {
      current[table] = Number((await client.query(`SELECT count(*) FROM sylon_private.${table} WHERE namespace IN (${literalList(namespaces)})`)).rows[0].count);
    }
    log(`Backup ${id}, ${source} database (namespaces ${namespaces.join(', ')}).`);
    for (const table of tables.filter(name => name !== 'migrations')) log(`  ${table}: ${current[table] ?? 0} rows now, ${expected(table)} in the backup.`);
    if (!apply) { log('Nothing changed. Run again with --yes to replace these rows with the backup.'); return { applied: false, current, manifest }; }

    // The writer lease of each namespace: refuses while a Sylon server is using the database.
    for (const namespace of namespaces) {
      const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked', ['sylon-writer:' + namespace]);
      if (!rows[0].locked) throw new Error(`A Sylon server is using namespace ${namespace}. Stop it (suspend the Render service) before restoring.`);
      locks.push(namespace);
    }
    await prepareSchema(client);
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL statement_timeout = 0');
      for (const table of tables.filter(name => name !== 'migrations')) await client.query(`DELETE FROM sylon_private.${table} WHERE namespace IN (${literalList(namespaces)})`);
      let batch = [], batchTable = null, batchBytes = 0, header = null;
      // Created just before reading: a readline interface drops lines emitted before its loop starts.
      const input = createInterface({ input: await openFileStream(key, file), crlfDelay: Infinity });
      const flush = async () => {
        if (!batch.length) return;
        const conflict = batchTable === 'migrations' ? ' ON CONFLICT (id) DO NOTHING' : '';
        await client.query(`INSERT INTO sylon_private.${batchTable} SELECT * FROM jsonb_populate_recordset(NULL::sylon_private.${batchTable}, $1::jsonb)${conflict}`, [JSON.stringify(batch)]);
        batch = []; batchBytes = 0;
      };
      for await (const line of input) {
        if (!line) continue;
        const item = JSON.parse(line);
        if (!header) { if (item.kind !== 'sylon-database-backup' || ![1, 2].includes(item.format)) throw new Error('Unknown archive format.'); header = item; continue; }
        if (!tables.includes(item.t)) throw new Error('Unknown table in archive.');
        if (item.t !== 'migrations' && !namespaces.includes(item.r.namespace)) throw new Error('The archive holds a namespace its manifest does not list.');
        for (const column of item.b ?? []) item.r[column] = '\\x' + Buffer.from(item.r[column], 'base64').toString('hex');
        if (item.t !== batchTable) { await flush(); batchTable = item.t; }
        if (item.o !== undefined) item.r.content = '\\x' + (await storedBlob(storage, key, item.o)).toString('hex');
        batch.push(item.r);
        batchBytes += line.length + (item.o === undefined ? 0 : item.r.content.length);
        if (batch.length >= 500 || batchBytes > 8_000_000) await flush();
      }
      await flush();
      for (const table of tables.filter(name => name !== 'migrations')) {
        const count = Number((await client.query(`SELECT count(*) FROM sylon_private.${table} WHERE namespace IN (${literalList(namespaces)})`)).rows[0].count);
        if (count !== expected(table)) throw new Error(`Restored ${table} has ${count} rows; the backup lists ${expected(table)}. Nothing was changed.`);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    log('Restored and checked: every table matches the backup\'s row counts.');
    return { applied: true, current, manifest };
  } finally {
    for (const namespace of locks) await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', ['sylon-writer:' + namespace]).catch(() => {});
    await client.end().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
}

const contentType = bytes => bytes.subarray(0, 4).toString('latin1') === '%PDF' ? 'application/pdf'
  : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : bytes.subarray(1, 4).toString('latin1') === 'PNG' ? 'image/png'
    : bytes.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : 'application/octet-stream';

// Copies the backup's files that are missing from the file bucket back into it. Files already there are left alone.
export async function restoreFiles({ env = process.env, id, apply = false, log = console.log }) {
  const settings = backupStorageSettings(env);
  const fileSettings = fileStorageSettings(env);
  if (!settings || !fileSettings) throw new Error('Restoring files needs the SYLON_BACKUP_* and SYLON_FILE_STORAGE_* settings.');
  const storage = backupStorage(settings);
  const key = archiveKey(settings.encryptionKey);
  const manifest = await readManifest(storage, id);
  const wanted = manifest.files?.objects ?? [];
  const files = supabaseFileStorage(fileSettings);
  await files.prepare();
  const present = new Set((await files.list('')).map(object => object.name));
  const missing = wanted.filter(name => !present.has(name));
  log(`Files: ${wanted.length} in the backup, ${missing.length} missing from the bucket.`);
  if (!apply) return { copied: 0, missing: missing.length };
  for (const name of missing) {
    const bytes = openBuffer(key, await storage.getBuffer('files/' + name));
    await files.put(name, bytes, contentType(bytes));
  }
  log(`Copied ${missing.length} files back.`);
  return { copied: missing.length, missing: missing.length };
}

// Due between 00:00 and 04:00 UTC when tonight's backup has not finished, or any time the last finished backup is
// over 30 hours old; never before retryAt (two hours after a failed run).
export function backupDue({ time, last, retryAt = 0 }) {
  if (time < retryAt) return false;
  const day = new Date(time);
  const tonight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  return (day.getUTCHours() < 4 && last < tonight) || time - last > 30 * 3_600_000;
}

// In the hosted server: runs the backup in a child process once a day between 00:00 and 04:00 UTC, or as soon as
// the last finished backup is over 30 hours old. Production check-ins let Sentry alert on a missed or failed night.
export function scheduleBackups({ env = process.env, now = () => Date.now(), log = console.log, interval = 15 * 60_000 } = {}) {
  if (env.SYLON_MODE !== 'pilot' || env.SYLON_BACKUP_SCHEDULE === 'off' || !backupStorageSettings(env)) return null;
  const storage = backupStorage(backupStorageSettings(env), { now });
  let last = null, running = null, stopped = false, retryAt = 0;
  const lastFinished = async () => {
    const runs = (await listBackups(storage)).filter(run => run.complete);
    return runs.length ? timeOf(runs.at(-1).id) : 0;
  };
  async function check() {
    if (running || stopped) return;
    try {
      last ??= await lastFinished();
      if (!backupDue({ time: now(), last, retryAt })) return;
      running = new Promise(resolve => {
        const child = fork(new URL('./backup-job.mjs', import.meta.url), [], { env: { ...env, SYLON_BACKUP_CHECK_IN: env.SYLON_ENVIRONMENT === 'staging' ? '0' : '1' },
          execArgv: ['--max-old-space-size=192'], stdio: 'inherit' });
        child.on('exit', code => {
          if (code === 0) last = now();
          else { retryAt = now() + 2 * 3_600_000; log('The nightly backup failed; it will be retried in two hours.'); }
          resolve(code);
        });
        child.on('error', () => resolve(1));
      });
      await running;
    } catch (error) { log('The backup schedule could not check the backup bucket: ' + error.message); }
    finally { running = null; }
  }
  const timer = setInterval(check, interval);
  timer.unref();
  const first = setTimeout(check, 2 * 60_000);
  first.unref();
  return { check, stop() { stopped = true; clearInterval(timer); clearTimeout(first); } };
}
