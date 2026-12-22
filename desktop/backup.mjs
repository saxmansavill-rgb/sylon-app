// Back up and restore for "Just me" (docs/backup.md). One file holds the records, photos and documents.
//
// File layout: "SYLOBAK1", a 4 byte header length, a JSON header, the body, then a tail.
// Body: a 4 byte manifest length, a JSON manifest { entries: [{ name, size, sha256 }] }, then each entry's bytes
// in manifest order. The first entry is records.json; the rest are photos/<id> and documents/<id>.
// Without a password the tail is the SHA-256 of everything before it. With one, the body is AES-256-GCM
// (the header is authenticated with it), the tail is the tag, and the key comes from scrypt.
// Only the record store goes in: no sign-in sessions, AI keys or settings, or other files of the data folder.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { access, mkdir, open, readdir, readFile, rename, rm, statfs, copyFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { allowedFile } from '../src/attachments.mjs';
import { listingDetails } from '../src/listing-details.mjs';
import { openStore } from '../src/store.mjs';
import { registerSqlite, sqliteFile } from '../src/sqlite-storage.mjs';

export const extension = 'sylonbackup';
export const reminderDays = 14;
const magic = Buffer.from('SYLOBAK1');
const format = 1;
const cost = { N: 2 ** 17, r: 8, p: 1 };
const chunkSize = 1024 * 1024;
const limits = { header: 4096, manifest: 16 * 1024 * 1024, records: 128 * 1024 * 1024, file: 25 * 1024 * 1024, entries: 100_000 };
const fileName = /^(photos|documents)\/[a-f0-9-]{36}$/;
const photoTypes = ['image/jpeg', 'image/png', 'image/webp'];
const recordStore = 'workspace';
// Settings of this computer's AI, kept through a restore and never written to a backup.
const localStores = ['local-ai', 'hosted-ai'];
const localFiles = ['hosted-ai-secret'];

export class BackupError extends Error {}
const damaged = () => new BackupError('This backup is damaged or was not copied completely. Nothing on this computer was changed.');
const notBackup = () => new BackupError('This is not a Sylon backup file.');
export function plainError(error, action = 'restore') {
  if (error instanceof BackupError) return error.message;
  if (error.code === 'ENOSPC' || error.code === 'EDQUOT') {
    return action === 'backup' ? 'There is not enough free space where you are saving. The backup was not made.'
      : 'There is not enough free space on this computer. Nothing was changed.';
  }
  if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) return action === 'backup' ? 'Sylon may not save in that folder. Choose another one.' : 'Sylon could not read or change those files. Nothing was changed.';
  return action === 'backup' ? 'The backup could not be made. Try again, or choose another folder.' : 'The restore could not finish. Your records were not replaced.';
}

const exists = path => access(path).then(() => true, () => false);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const inside = (folder, path) => { const way = relative(resolve(folder), resolve(path)); return way === '' || (!way.startsWith('..') && resolve(folder, way) === resolve(path)); };
const newer = (version, than) => {
  const a = String(version).split('.').map(Number), b = String(than).split('.').map(Number);
  for (let index = 0; index < 3; index++) if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) > (b[index] || 0);
  return false;
};

async function sync(path) {
  // Folders cannot be opened for syncing on Windows.
  let handle;
  try { handle = await open(path, 'r'); await handle.sync(); }
  catch (error) { if (!['EISDIR', 'EPERM', 'EACCES', 'EINVAL'].includes(error.code)) throw error; }
  finally { await handle?.close(); }
}
async function writeDurably(file, data) {
  const temporary = file + '.tmp';
  const handle = await open(temporary, 'w', 0o600);
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, file);
  await sync(dirname(file));
}

async function withDatabase(file, work) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  try { db.exec('PRAGMA busy_timeout=5000'); return work(db); } finally { db.close(); }
}

// One read transaction, so the records are one moment's records even while the app is saving.
function readRecords(workspace) {
  return withDatabase(join(workspace, sqliteFile), db => {
    db.exec('BEGIN');
    try {
      const meta = db.prepare('SELECT value FROM store_meta WHERE name=?').get(recordStore);
      if (!meta) throw new BackupError('There are no records to back up yet.');
      const rows = db.prepare('SELECT collection,id,position,value FROM records WHERE name=? ORDER BY collection,position,id').all(recordStore)
        .map(row => [row.collection, row.id, row.position, row.collection === 'leadSources' ? withoutKey(row.value) : row.value]);
      const migrations = db.prepare('SELECT id FROM migrations ORDER BY id').all().map(row => row.id);
      return { meta: meta.value, rows, migrations };
    } finally { db.exec('COMMIT'); }
  });
}
// A lead source keeps a fingerprint of its connection key. A restored source is connected again with a new key.
function withoutKey(text) {
  const { keyHash, ...source } = JSON.parse(text);
  return JSON.stringify(source);
}

export function summaryOf(records) {
  const rows = name => records.rows.filter(row => row[0] === name).map(row => JSON.parse(row[3]));
  return { contacts: rows('contacts').filter(row => !row.mergedInto).length, listings: rows('listings').length,
    deals: rows('deals').length, enquiries: rows('leads').filter(row => !row.deletedAt).length };
}

// The ids of the photos and documents the records point to.
function referenced(records) {
  const names = [];
  for (const [collection, , , text] of records.rows) {
    if (!['listings', 'attachments', 'deals'].includes(collection)) continue;
    const row = JSON.parse(text);
    if (collection === 'listings' && row.photo?.url) names.push('photos/' + String(row.photo.url).slice('/photos/'.length));
    if (collection === 'attachments') names.push('documents/' + row.id);
    if (collection === 'deals') for (const document of row.documents ?? []) names.push('documents/' + document.id);
  }
  return names;
}

async function listFiles(workspace) {
  const names = [];
  for (const folder of ['photos', 'documents']) {
    let found;
    try { found = await readdir(join(workspace, folder), { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const entry of found) if (entry.isFile() && fileName.test(folder + '/' + entry.name)) names.push(folder + '/' + entry.name);
  }
  return names.sort();
}

// The records and the files that belong to them. A photo replaced while we look is found on the next try.
async function collect(workspace) {
  for (let attempt = 1; ; attempt++) {
    const records = await readRecords(workspace);
    const files = [];
    let moved = false;
    for (const name of await listFiles(workspace)) {
      try {
        const bytes = await readFile(join(workspace, name));
        if (bytes.length > limits.file) throw new BackupError('A photo or document is too large to back up.');
        files.push({ name, size: bytes.length, sha256: sha256(bytes) });
      } catch (error) { if (error.code !== 'ENOENT') throw error; moved = true; }
    }
    const have = new Set(files.map(file => file.name));
    const missing = [...new Set(referenced(records).filter(name => !have.has(name)))];
    if (!(moved || missing.length) || attempt >= 3) return { records, files, missing: missing.length };
  }
}

const deriveKey = async (password, salt) => {
  const bytes = await promisify(scrypt)(password.normalize('NFKC'), salt, 64, { ...cost, maxmem: 256 * 1024 * 1024 });
  return { key: bytes.subarray(0, 32), check: sha256(bytes.subarray(32)) };
};
const lengthOf = number => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(number); return bytes; };

export async function createBackup({ workspace, destination, password = '', appVersion, now = new Date(), openFile = open }) {
  if (inside(dirname(workspace), destination)) throw new BackupError('Choose a folder outside Sylon\'s own records, such as Documents or a memory stick.');
  if (password && password.length < 8) throw new BackupError('Use a password of at least 8 characters.');
  const { records, files, missing } = await collect(workspace);
  const recordBytes = Buffer.from(JSON.stringify(records));
  const entries = [{ name: 'records.json', size: recordBytes.length, sha256: sha256(recordBytes) }, ...files];
  if (recordBytes.length > limits.records || entries.length > limits.entries) throw new BackupError('These records are too large for one backup file.');
  const manifest = Buffer.from(JSON.stringify({ entries }));

  const header = { format, app: appVersion, created: now.toISOString(), protected: Boolean(password) };
  let cipher;
  let key;
  if (password) {
    const salt = randomBytes(16), iv = randomBytes(12);
    const derived = await deriveKey(password, salt);
    key = derived.key;
    Object.assign(header, { kdf: { name: 'scrypt', ...cost, salt: salt.toString('base64') }, iv: iv.toString('base64'), check: derived.check });
    cipher = createCipheriv('aes-256-gcm', key, iv);
  }
  const headerBytes = Buffer.from(JSON.stringify(header));
  const front = Buffer.concat([magic, lengthOf(headerBytes.length), headerBytes]);
  cipher?.setAAD(front);
  const hash = createHash('sha256');

  const temporary = destination + '.partial';
  let handle;
  try {
    handle = await openFile(temporary, 'w', 0o600);
    const write = async bytes => {
      for (let done = 0; done < bytes.length;) done += (await handle.write(bytes, done, bytes.length - done)).bytesWritten;
    };
    const put = async bytes => { const out = cipher ? cipher.update(bytes) : bytes; if (!cipher) hash.update(out); await write(out); };
    if (!cipher) hash.update(front);
    await write(front);
    await put(lengthOf(manifest.length));
    await put(manifest);
    await put(recordBytes);
    for (const file of files) {
      const bytes = await readFile(join(workspace, file.name));
      if (sha256(bytes) !== file.sha256) throw new BackupError('A photo or document changed while the backup was being made. Try again.');
      await put(bytes);
    }
    if (cipher) { await write(cipher.final()); await write(cipher.getAuthTag()); }
    else await write(hash.digest());
    await handle.sync();
    await handle.close();
    handle = undefined;
    // Read it all back before saying it worked.
    const read = await readBackup(temporary, { password, appVersion });
    if (read.summary.files !== files.length || read.records.rows.length !== records.rows.length) {
      throw new BackupError('The backup did not read back correctly. Try again.');
    }
    await rename(temporary, destination);
    await sync(dirname(destination));
    return { ...read.summary, missing };
  } catch (error) {
    await handle?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function readExactly(handle, length, position) {
  const bytes = Buffer.alloc(length);
  for (let done = 0; done < length;) {
    const { bytesRead } = await handle.read(bytes, done, length - done, position + done);
    if (!bytesRead) throw damaged();
    done += bytesRead;
  }
  return bytes;
}

async function readFront(handle, size) {
  if (size < 12) throw notBackup();
  const start = await readExactly(handle, 12, 0);
  if (!start.subarray(0, 8).equals(magic)) throw notBackup();
  const length = start.readUInt32BE(8);
  if (length > limits.header || 12 + length > size) throw damaged();
  const bytes = await readExactly(handle, length, 12);
  let header;
  try { header = JSON.parse(bytes.toString('utf8')); } catch { throw damaged(); }
  if (!header || typeof header !== 'object' || typeof header.app !== 'string' || !/^\d+\.\d+\.\d+/.test(header.app) ||
      typeof header.created !== 'string' || Number.isNaN(Date.parse(header.created))) throw damaged();
  return { header, front: Buffer.concat([start, bytes]) };
}

function checkVersion(header, appVersion) {
  if (header.format > format || newer(header.app, appVersion)) {
    throw new BackupError('This backup was made with a newer Sylon (version ' + header.app.slice(0, 20) + '). Update Sylon on this computer first. Nothing was changed.');
  }
  if (header.format !== format) throw damaged();
}

export async function peekBackup(file, { appVersion }) {
  const handle = await open(file, 'r');
  try {
    const { header } = await readFront(handle, (await handle.stat()).size);
    checkVersion(header, appVersion);
    return { protected: header.protected === true, created: header.created, app: header.app };
  } finally { await handle.close(); }
}

function parseManifest(bytes, available) {
  let entries;
  try { ({ entries } = JSON.parse(bytes.toString('utf8'))); } catch { throw damaged(); }
  if (!Array.isArray(entries) || !entries.length || entries.length > limits.entries) throw damaged();
  const names = new Set();
  let total = 0;
  for (const [index, entry] of entries.entries()) {
    const name = entry?.name;
    if (typeof name !== 'string' || names.has(name) || (index === 0 ? name !== 'records.json' : !fileName.test(name)) ||
        !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > (index === 0 ? limits.records : limits.file) ||
        !/^[a-f0-9]{64}$/.test(entry.sha256)) throw damaged();
    names.add(name);
    total += entry.size;
  }
  // The sizes must account for every byte, so nothing can claim to unpack into more than the file holds.
  if (total !== available) throw damaged();
  return entries;
}

// Values the app checks when they are typed, and then trusts: a file from elsewhere must pass the same checks.
function checkRow(collection, value) {
  if (collection === 'listings') {
    listingDetails(value);
    // The server sends a photo with the type saved beside it, so only picture types may come in.
    if (value.photo && (!/^\/photos\/[a-f0-9-]{36}$/.test(value.photo.url) || !photoTypes.includes(value.photo.contentType))) throw damaged();
  }
  if (collection === 'attachments' && !allowedFile(value)) throw damaged();
  if (collection === 'deals') {
    if (value.documentUrl && new URL(value.documentUrl).protocol !== 'https:') throw damaged();
    for (const document of value.documents ?? []) if (!allowedFile({ ...document, type: 'application/pdf' })) throw damaged();
  }
}

function parseRecords(bytes) {
  let data;
  try {
    data = JSON.parse(bytes.toString('utf8'));
    const meta = JSON.parse(data.meta);
    if (!meta || meta.format !== 1 || !Array.isArray(meta.keys) || !Array.isArray(meta.collections) ||
        !Array.isArray(data.rows) || !Array.isArray(data.migrations)) throw damaged();
    const seen = new Set();
    for (const row of data.rows) {
      const [collection, id, position, text] = row;
      const value = JSON.parse(text);
      const key = collection + '\n' + id;
      if (typeof collection !== 'string' || !/^[A-Za-z]{1,60}$/.test(collection) || typeof id !== 'string' || !id || id.length > 300 ||
          !Number.isFinite(position) || value?.id !== id || seen.has(key)) throw damaged();
      seen.add(key);
      checkRow(collection, value);
    }
  } catch { throw damaged(); }
  return data;
}

// Reads a whole backup, checking every byte. With `into` the photos and documents are written there; the caller
// removes that folder if this throws.
export async function readBackup(file, { password = '', appVersion, into } = {}) {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const { header, front } = await readFront(handle, size);
    checkVersion(header, appVersion);
    let decipher;
    const tailLength = header.protected === true ? 16 : 32;
    const bodyLength = size - front.length - tailLength;
    if (bodyLength < 4) throw damaged();
    const tail = await readExactly(handle, tailLength, size - tailLength);
    const hash = createHash('sha256').update(front);
    if (header.protected === true) {
      if (!password) throw new BackupError('Enter the password for this backup.');
      const { kdf, iv, check } = header;
      if (kdf?.name !== 'scrypt' || kdf.N !== cost.N || kdf.r !== cost.r || kdf.p !== cost.p || typeof kdf.salt !== 'string' || typeof iv !== 'string' || !/^[a-f0-9]{64}$/.test(check)) throw damaged();
      const salt = Buffer.from(kdf.salt, 'base64'), nonce = Buffer.from(iv, 'base64');
      if (salt.length !== 16 || nonce.length !== 12) throw damaged();
      const derived = await deriveKey(password, salt);
      if (!timingSafeEqual(Buffer.from(derived.check), Buffer.from(check))) throw new BackupError('That password does not open this backup.');
      decipher = createDecipheriv('aes-256-gcm', derived.key, nonce);
      decipher.setAAD(front);
      decipher.setAuthTag(tail);
    }

    let position = front.length, left = bodyLength, held = Buffer.alloc(0);
    // The next `length` bytes of the body, decrypted when needed.
    const take = async length => {
      const parts = [held];
      let have = held.length;
      while (have < length) {
        if (!left) throw damaged();
        const raw = await readExactly(handle, Math.min(chunkSize, left), position);
        position += raw.length;
        left -= raw.length;
        const plain = decipher ? decipher.update(raw) : raw;
        if (!decipher) hash.update(raw);
        parts.push(plain);
        have += plain.length;
      }
      const all = Buffer.concat(parts);
      held = all.subarray(length);
      return all.subarray(0, length);
    };

    const manifestLength = (await take(4)).readUInt32BE(0);
    if (manifestLength > limits.manifest || manifestLength > bodyLength - 4) throw damaged();
    const entries = parseManifest(await take(manifestLength), bodyLength - 4 - manifestLength);
    if (into) {
      const space = await statfs(into);
      // Room for the files, the database written from the records, and a margin.
      if (space.bavail * space.bsize < bodyLength + entries[0].size * 2 + 20 * 1024 * 1024) throw Object.assign(new Error('No space.'), { code: 'ENOSPC' });
    }
    let recordBytes;
    for (const [index, entry] of entries.entries()) {
      const bytes = await take(entry.size);
      if (sha256(bytes) !== entry.sha256) throw damaged();
      if (index === 0) { recordBytes = Buffer.from(bytes); continue; }
      if (!into) continue;
      const target = join(into, entry.name); // entry.name matched fileName: it cannot leave the folder
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const out = await open(target, 'wx', 0o600);
      try { await out.writeFile(bytes); await out.sync(); } finally { await out.close(); }
    }
    if (decipher) { try { decipher.final(); } catch { throw damaged(); } }
    else if (!timingSafeEqual(hash.digest(), tail)) throw damaged();
    const records = parseRecords(recordBytes);
    const files = new Set(entries.slice(1).map(entry => entry.name));
    return { records, summary: { created: header.created, app: header.app, protected: header.protected === true, ...summaryOf(records),
      files: files.size, photos: [...files].filter(name => name.startsWith('photos/')).length,
      documents: [...files].filter(name => name.startsWith('documents/')).length } };
  } finally { await handle.close(); }
}

// ---- Restore: unpack beside the live records, then change places. ----

export const liveFolder = userData => join(userData, 'workspace');
const stagingFolder = userData => join(userData, 'restore-staging');
const journalFile = userData => join(userData, 'restore-journal.json');
const keptFolder = 'Records before restore';

export const discardStaged = userData => rm(stagingFolder(userData), { recursive: true, force: true });

async function writeDatabase(folder, records) {
  const database = await registerSqlite(folder);
  try {
    const known = new Set(database.db.prepare('SELECT id FROM migrations').all().map(row => row.id));
    if (records.migrations.some(id => !known.has(id))) throw new BackupError('This backup was made with a newer Sylon. Update Sylon on this computer first. Nothing was changed.');
    const now = new Date().toISOString();
    database.db.exec('BEGIN');
    database.db.prepare('INSERT INTO store_meta(name,value) VALUES(?,?)').run(recordStore, records.meta);
    const insert = database.db.prepare('INSERT INTO records(name,collection,id,position,value,updated_at) VALUES(?,?,?,?,?,?)');
    for (const [collection, id, position, text] of records.rows) insert.run(recordStore, collection, id, position, text, now);
    database.db.exec('COMMIT');
    // The records must open in this version of Sylon before they may replace anything.
    try { await openStore(folder, { demo: false }); }
    catch { throw damaged(); }
  } finally { database.close(); }
}

// Checks a chosen backup and unpacks it beside the live records. Nothing live is touched.
export async function stageRestore({ userData, file, password, appVersion }) {
  const staging = stagingFolder(userData);
  await discardStaged(userData);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    const { records, summary } = await readBackup(file, { password, appVersion, into: staging });
    await writeDatabase(staging, records);
    return summary;
  } catch (error) { await discardStaged(userData); throw error; }
}

// The records kept before an earlier restore, copied to be put back (undo).
export async function stagePrevious({ userData, previous }) {
  const source = join(userData, previous);
  if (!inside(join(userData, keptFolder), source) || !await exists(join(source, sqliteFile))) throw new BackupError('The earlier records are no longer there.');
  const staging = stagingFolder(userData);
  await discardStaged(userData);
  try {
    await copyTree(source, staging);
    return summaryOf(await readRecords(staging));
  } catch (error) { await discardStaged(userData); throw error; }
}
async function copyTree(from, to) {
  await mkdir(to, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.isDirectory()) await copyTree(join(from, entry.name), join(to, entry.name));
    else if (entry.isFile()) { await copyFile(join(from, entry.name), join(to, entry.name)); await sync(join(to, entry.name)); }
  }
  await sync(to);
}

async function carryLocalSettings(live, staging) {
  for (const name of localFiles) if (await exists(join(live, name))) await copyFile(join(live, name), join(staging, name));
  if (!await exists(join(live, sqliteFile))) return;
  const marks = localStores.map(() => '?').join(',');
  const { meta, rows } = await withDatabase(join(live, sqliteFile), db => ({
    meta: db.prepare('SELECT name,value,version FROM store_meta WHERE name IN (' + marks + ')').all(...localStores),
    rows: db.prepare('SELECT name,collection,id,position,value,updated_at FROM records WHERE name IN (' + marks + ')').all(...localStores)
  }));
  await withDatabase(join(staging, sqliteFile), db => {
    db.prepare('DELETE FROM records WHERE name IN (' + marks + ')').run(...localStores);
    db.prepare('DELETE FROM store_meta WHERE name IN (' + marks + ')').run(...localStores);
    const addMeta = db.prepare('INSERT INTO store_meta(name,value,version) VALUES(?,?,?)');
    for (const row of meta) addMeta.run(row.name, row.value, row.version);
    const add = db.prepare('INSERT INTO records(name,collection,id,position,value,updated_at) VALUES(?,?,?,?,?,?)');
    for (const row of rows) add.run(row.name, row.collection, row.id, row.position, row.value, row.updated_at);
  });
}

const stamp = date => date.getFullYear() + '-' + [date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-') +
  ' ' + [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0')).join('.');

// Windows can hold a folder for a moment (virus scanners), so a refused move is tried again.
async function move(from, to) {
  for (let attempt = 1; ; attempt++) {
    try { return await rename(from, to); }
    catch (error) { if (attempt >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error; }
    await new Promise(done => setTimeout(done, 200));
  }
}

// Puts the staged records in place. The workspace server must be stopped. A journal written first means that
// after a power cut recoverRestore leaves either the earlier records or the new ones, never a mix.
export async function swapStaged(userData, { now = new Date(), step = () => {} } = {}) {
  const live = liveFolder(userData), staging = stagingFolder(userData);
  if (!await exists(join(staging, sqliteFile))) throw new BackupError('Choose the backup again.');
  await carryLocalSettings(live, staging);
  for (const name of await readdir(staging)) await sync(join(staging, name));
  await sync(staging);
  await mkdir(join(userData, keptFolder), { recursive: true, mode: 0o700 });
  let previous = join(keptFolder, stamp(now));
  for (let number = 2; await exists(join(userData, previous)); number++) previous = join(keptFolder, stamp(now) + ' (' + number + ')');
  await writeDurably(journalFile(userData), JSON.stringify({ previous }) + '\n');
  step('journal');
  try {
    if (await exists(live)) await move(live, join(userData, previous));
    step('moved');
    await move(staging, live);
    step('placed');
  } catch (error) {
    if (!await exists(live) && await exists(join(userData, previous))) await move(join(userData, previous), live);
    await discardStaged(userData);
    await rm(journalFile(userData), { force: true });
    throw error;
  }
  await sync(userData);
  await rm(journalFile(userData), { force: true });
  return { previous };
}

// Run before anything opens the records. Finishes or forgets a restore that was cut off.
export async function recoverRestore(userData) {
  const live = liveFolder(userData), staging = stagingFolder(userData);
  let journal;
  try { journal = JSON.parse(await readFile(journalFile(userData), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  if (journal && !await exists(live)) {
    // The earlier records had already been set aside, and the new ones were complete before that.
    if (await exists(staging)) await move(staging, live);
    else if (typeof journal.previous === 'string' && inside(join(userData, keptFolder), join(userData, journal.previous))) await move(join(userData, journal.previous), live);
  }
  await discardStaged(userData);
  await rm(journalFile(userData), { force: true });
}

// ---- When to remind ----

const stateFile = userData => join(userData, 'backup-state.json');
export async function readBackupState(userData) {
  try { const state = JSON.parse(await readFile(stateFile(userData), 'utf8')); return state && typeof state === 'object' ? state : {}; }
  catch { return {}; }
}
export async function saveBackupState(userData, change) {
  const state = { ...await readBackupState(userData), ...change };
  await writeDurably(stateFile(userData), JSON.stringify(state) + '\n');
  return state;
}

// Records a person added themselves. Example (demo) records do not count.
async function firstRealRecord(workspace) {
  if (!await exists(join(workspace, sqliteFile))) return null;
  return withDatabase(join(workspace, sqliteFile), db => {
    const row = db.prepare(`SELECT count(*) AS total, min(coalesce(nullif(json_extract(value,'$.createdAt'),''), updated_at)) AS first FROM records
      WHERE name=? AND collection IN ('listings','contacts','leads','conversations','tasks','calendar','deals') AND json_extract(value,'$.demoDataset') IS NULL`).get(recordStore);
    return row.total ? row.first : null;
  });
}

export async function reminder(userData, now = new Date()) {
  let state = await readBackupState(userData);
  const first = await firstRealRecord(liveFolder(userData));
  if (first && !state.firstRealAt) state = await saveBackupState(userData, { firstRealAt: first });
  const since = Date.parse(state.lastBackupAt ?? state.firstRealAt ?? '');
  const due = Boolean(first) && now - since >= reminderDays * 86_400_000 && !(Date.parse(state.snoozedUntil ?? '') > now);
  return { due, lastBackupAt: state.lastBackupAt ?? null };
}

export const defaultName = (now = new Date()) => 'Sylon backup ' + stamp(now).slice(0, 10) + '.' + extension;