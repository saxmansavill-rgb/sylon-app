import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.mjs';
import { closeSqlite, registerSqlite } from '../src/sqlite-storage.mjs';
import { addDemoData } from '../src/demo-data.mjs';
import { createBackup, discardStaged, liveFolder, peekBackup, readBackup, recoverRestore, reminder, saveBackupState, stagePrevious,
  stageRestore, swapStaged } from '../desktop/backup.mjs';
import { registerBackup } from '../desktop/backup-ipc.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const options = { skip: sqlite ? false : 'this Node has no SQLite (run with Electron)' };
const appVersion = '2.6.0';
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(4000, 7)]);
const pdf = Buffer.from('%PDF-1.4 fictional identity copy ' + 'x'.repeat(5000));

const inFolder = async work => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-backup-'));
  try { await work(directory); } finally { closeSqlite(); await rm(directory, { recursive: true, force: true }); }
};

// A "Just me" data folder: a contact, a listing with a photo, an attached PDF, a deal with a document.
async function computer(directory, name = 'Thandi Fictional') {
  const userData = join(directory, randomUUID());
  const workspace = liveFolder(userData);
  const database = await registerSqlite(workspace);
  const store = await openStore(workspace, { demo: false });
  const photo = randomUUID(), attachment = randomUUID(), document = randomUUID();
  await mkdir(join(workspace, 'photos'), { recursive: true });
  await mkdir(join(workspace, 'documents'), { recursive: true });
  await writeFile(join(workspace, 'photos', photo), jpeg);
  await writeFile(join(workspace, 'documents', attachment), pdf);
  await writeFile(join(workspace, 'documents', document), pdf);
  await writeFile(join(workspace, 'hosted-ai-secret'), 'SECRET-FILE-CONTENT');
  await store.update(state => {
    state.contacts.push({ id: 'contact-1', name, phones: ['+27821234567'], emails: [], tags: [], createdAt: '2026-11-01T08:00:00.000Z' });
    state.listings.push({ id: 'listing-1', title: '3 Fictional Road', area: 'Parkhurst', price: 2000000, status: 'Active',
      photo: { url: '/photos/' + photo, contentType: 'image/jpeg', sizeBytes: jpeg.length } });
    state.attachments.push({ id: attachment, recordType: 'contact', recordId: 'contact-1', purpose: 'fica', name: 'id.pdf', type: 'application/pdf', size: pdf.length, addedAt: '2026-11-01T08:00:00.000Z' });
    state.deals.push({ id: 'deal-1', title: 'Sale', documents: [{ id: document, name: 'offer.pdf', size: pdf.length }] });
    state.leadSources = [{ id: 'source-1', label: 'Website', keyHash: 'ab'.repeat(32) }];
  });
  // The AI settings are stores of their own, beside the records.
  database.db.prepare('INSERT INTO store_meta(name,value) VALUES(?,?)').run('hosted-ai', JSON.stringify({ format: 1, keys: ['encryptedKey'], collections: [], inline: { encryptedKey: 'SAVED-API-KEY' } }));
  database.close();
  return { userData, workspace, files: { photo, attachment, document } };
}

const records = async workspace => {
  const database = await registerSqlite(workspace);
  const state = (await openStore(workspace, { demo: false })).snapshot();
  database.close();
  return state;
};
const contents = async workspace => Object.fromEntries(await Promise.all(['photos', 'documents'].map(async folder =>
  [folder, await Promise.all((await readdir(join(workspace, folder)).catch(() => [])).sort().map(async name =>
    [name, createHash('sha256').update(await readFile(join(workspace, folder, name))).digest('hex')]))])));
const picture = async workspace => ({ state: await records(workspace), files: await contents(workspace) });
const backup = (computerAt, destination, password) => createBackup({ workspace: computerAt.workspace, destination, password, appVersion });
const nothingStaged = async userData => assert.equal(await stat(join(userData, 'restore-staging')).catch(() => null), null);

for (const password of ['', 'correct horse battery']) {
  test('a backup ' + (password ? 'with' : 'without') + ' a password restores every record and file on another computer', options, () => inFolder(async directory => {
    const old = await computer(directory), next = await computer(directory, 'Someone Else');
    const file = join(directory, 'records.sylonbackup');
    const made = await backup(old, file, password);
    assert.equal(made.contacts, 1);
    assert.equal(made.listings, 1);
    assert.equal(made.deals, 1);
    assert.equal(made.photos, 1);
    assert.equal(made.documents, 2);
    assert.equal(made.missing, 0);
    assert.equal(made.protected, Boolean(password));
    const bytes = await readFile(file);
    for (const secret of ['SECRET-FILE-CONTENT', 'SAVED-API-KEY', 'ab'.repeat(32), 'hosted-ai']) assert.equal(bytes.includes(secret), false, secret);
    assert.equal(bytes.includes('Thandi Fictional'), !password);
    assert.equal(bytes.includes('fictional identity copy'), !password);
    assert.deepEqual(await peekBackup(file, { appVersion }), { protected: Boolean(password), created: made.created, app: appVersion });

    const before = await picture(next.workspace);
    const summary = await stageRestore({ userData: next.userData, file, password, appVersion });
    assert.equal(summary.contacts, 1);
    closeSqlite();
    assert.deepEqual(await picture(next.workspace), before, 'checking a backup changes nothing');
    const { previous } = await swapStaged(next.userData);
    const wanted = structuredClone(await picture(old.workspace));
    delete wanted.state.leadSources[0].keyHash;
    const restored = await picture(next.workspace);
    assert.deepEqual(restored, JSON.parse(JSON.stringify(wanted)));
    // This computer's own AI key stays; the earlier records are kept and can be put back.
    assert.equal(await readFile(join(next.workspace, 'hosted-ai-secret'), 'utf8'), 'SECRET-FILE-CONTENT');
    const database = await registerSqlite(next.workspace);
    assert.match(database.db.prepare("SELECT value FROM store_meta WHERE name='hosted-ai'").get().value, /SAVED-API-KEY/);
    database.close();
    assert.deepEqual(await picture(join(next.userData, previous)), before);
    await stagePrevious({ userData: next.userData, previous });
    const undone = await swapStaged(next.userData);
    assert.deepEqual(await picture(next.workspace), before);
    assert.notEqual(undone.previous, previous);
    assert.deepEqual(await picture(join(next.userData, previous)), before, 'kept folders are never emptied');
  }));
}

// Writes a backup file by hand, with a right checksum, to send in things Sylon would never write.
async function crafted(file, entries, { header = {}, manifest } = {}) {
  const head = Buffer.from(JSON.stringify({ format: 1, app: appVersion, created: '2026-12-22T10:00:00.000Z', protected: false, ...header }));
  const list = manifest ?? entries.map(([name, bytes]) => ({ name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }));
  const listed = Buffer.from(JSON.stringify({ entries: list }));
  const length = number => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(number); return bytes; };
  const all = Buffer.concat([Buffer.from('SYLOBAK1'), length(head.length), head, length(listed.length), listed, ...entries.map(entry => entry[1])]);
  await writeFile(file, Buffer.concat([all, createHash('sha256').update(all).digest()]));
}
const recordsOf = (rows = [], extra = {}) => Buffer.from(JSON.stringify({ meta: JSON.stringify({ format: 1, keys: ['contacts', 'listings'], collections: ['contacts', 'listings'], inline: {} }), rows, migrations: ['0001-records'], ...extra }));

test('a damaged, cut short, wrong or hostile file changes nothing', options, () => inFolder(async directory => {
  const here = await computer(directory);
  const file = join(directory, 'good.sylonbackup'), bad = join(directory, 'bad.sylonbackup');
  await backup(here, file);
  const sealed = join(directory, 'sealed.sylonbackup');
  await backup(here, sealed, 'correct horse battery');
  const before = await picture(here.workspace);
  const refused = async (pattern, password = '') => {
    await assert.rejects(stageRestore({ userData: here.userData, file: bad, password, appVersion }), pattern);
    await nothingStaged(here.userData);
    closeSqlite();
    assert.deepEqual(await picture(here.workspace), before);
  };
  for (const [source, password] of [[file, ''], [sealed, 'correct horse battery']]) {
    const bytes = await readFile(source);
    for (const length of [0, 7, 11, 40, Math.floor(bytes.length / 2), bytes.length - 1]) {
      await writeFile(bad, bytes.subarray(0, length));
      await refused(/damaged|not a Sylon/, password);
    }
    // One changed byte anywhere: header, manifest, records, a file, the tail.
    for (const at of [3, 20, 200, Math.floor(bytes.length / 3), bytes.length - 3000, bytes.length - 1]) {
      const copy = Buffer.from(bytes);
      copy[at] ^= 1;
      await writeFile(bad, copy);
      await refused(/damaged|not a Sylon|password|newer Sylon/, password);
    }
    await writeFile(bad, Buffer.concat([bytes, Buffer.from('more')]));
    await refused(/damaged/, password);
  }
  await writeFile(bad, await readFile(sealed));
  await refused(/does not open/, 'wrong password');
  await refused(/Enter the password/);
  await writeFile(bad, 'name,phone\nA,1\n');
  await refused(/not a Sylon backup/);

  const id = randomUUID();
  for (const name of ['photos/../../evil', '../evil', '/etc/evil', 'photos/' + id + '/x', 'workspace/sylon.sqlite', 'hosted-ai-secret']) {
    await crafted(bad, [['records.json', recordsOf()], [name, Buffer.from('x')]]);
    await refused(/damaged/);
  }
  assert.equal(await stat(join(directory, 'evil')).catch(() => null), null);
  await crafted(bad, [['records.json', recordsOf()], ['photos/' + id, jpeg], ['photos/' + id, jpeg]]);
  await refused(/damaged/);
  await crafted(bad, [['records.json', recordsOf()]], { manifest: [{ name: 'records.json', size: 2 ** 50, sha256: 'a'.repeat(64) }] });
  await refused(/damaged/);
  await crafted(bad, [['records.json', recordsOf()]], { header: { protected: true, kdf: { name: 'scrypt', N: 2 ** 30, r: 8, p: 1, salt: 'AAAA' }, iv: 'AAAA', check: 'a'.repeat(64) } });
  await refused(/damaged/, 'any password here');
  const hostile = JSON.stringify({ id: 'l', title: 'x', photo: { url: '/photos/' + id, contentType: 'text/html' } });
  await crafted(bad, [['records.json', recordsOf([['listings', 'l', 0, hostile]])]]);
  await refused(/damaged/);
  // What the app checks when it is typed is checked again when it comes in from a file.
  for (const [collection, row] of [['attachments', { name: 'ID copy.command', type: 'application/x-sh' }], ['attachments', { name: 'ID copy.html', type: 'application/pdf' }],
    ['attachments', { name: '../ID copy.pdf', type: 'application/pdf' }], ['deals', { documentUrl: 'javascript:alert(1)' }],
    ['deals', { documents: [{ id, name: 'Offer.command' }] }], ['listings', { title: 'x', property24Url: 'https://example.test/1' }]]) {
    await crafted(bad, [['records.json', recordsOf([[collection, 'r', 0, JSON.stringify({ id: 'r', ...row })]])]]);
    await refused(/damaged/);
  }
  for (const rows of [[['contacts', 'a', 0, '{"id":"b"}']], [['contacts', 'a', 'x', '{"id":"a"}']], 'none']) {
    await crafted(bad, [['records.json', recordsOf(rows)]]);
    await refused(/damaged/);
  }
  await crafted(bad, [['records.json', recordsOf()]], { header: { app: '3.0.0' } });
  await refused(/newer Sylon \(version 3\.0\.0\)/);
  await crafted(bad, [['records.json', recordsOf()]], { header: { format: 2 } });
  await refused(/newer Sylon/);
  await crafted(bad, [['records.json', recordsOf([], { migrations: ['0001-records', '0009-later'] })]]);
  await refused(/newer Sylon/);
}));

test('a backup from an older version opens in a newer one', options, () => inFolder(async directory => {
  const here = await computer(directory);
  const file = join(directory, 'old.sylonbackup');
  await createBackup({ workspace: here.workspace, destination: file, appVersion: '2.6.0' });
  assert.equal((await readBackup(file, { appVersion: '2.10.1' })).summary.app, '2.6.0');
  await assert.rejects(readBackup(file, { appVersion: '2.5.9' }), /newer Sylon/);
}));

test('a backup that cannot be written leaves no half file and keeps the earlier one', options, () => inFolder(async directory => {
  const here = await computer(directory);
  const file = join(directory, 'records.sylonbackup');
  await writeFile(file, 'the earlier backup');
  const full = async (...args) => {
    const handle = await open(...args);
    let written = 0;
    return { sync: () => handle.sync(), close: () => handle.close(), write: async (bytes, at, length) => {
      if ((written += length) > 3000) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      return handle.write(bytes, at, length);
    } };
  };
  await assert.rejects(createBackup({ workspace: here.workspace, destination: file, appVersion, openFile: full }), { code: 'ENOSPC' });
  assert.equal(await readFile(file, 'utf8'), 'the earlier backup');
  assert.deepEqual((await readdir(directory)).filter(name => name.includes('partial')), []);
  await assert.rejects(backup(here, join(here.userData, 'inside.sylonbackup')), /outside Sylon/);
  await assert.rejects(backup(here, file, 'short'), /at least 8/);
}));

test('a photo that has gone missing is said, not hidden', options, () => inFolder(async directory => {
  const here = await computer(directory);
  await rm(join(here.workspace, 'photos', here.files.photo));
  const made = await backup(here, join(directory, 'a.sylonbackup'));
  assert.equal(made.missing, 1);
  assert.equal(made.photos, 0);
}));

test('a power cut during a restore leaves the earlier records or the new ones, never a mix', options, () => inFolder(async directory => {
  const source = await computer(directory, 'New Records');
  const file = join(directory, 'new.sylonbackup');
  await backup(source, file);
  const wanted = structuredClone(await picture(source.workspace));
  delete wanted.state.leadSources[0].keyHash;
  for (const [cut, expected] of [['journal', 'earlier'], ['moved', 'new'], ['placed', 'new']]) {
    const here = await computer(directory, 'Earlier Records');
    const before = await picture(here.workspace);
    await stageRestore({ userData: here.userData, file, appVersion });
    closeSqlite();
    const child = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { swapStaged } from ${JSON.stringify(new URL('../desktop/backup.mjs', import.meta.url).href)};
       await swapStaged(${JSON.stringify(here.userData)}, { step: at => { if (at === ${JSON.stringify(cut)}) process.kill(process.pid, 'SIGKILL'); } });`],
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    assert.notEqual(child.status, 0, cut);
    await recoverRestore(here.userData);
    assert.deepEqual(await picture(here.workspace), expected === 'new' ? JSON.parse(JSON.stringify(wanted)) : before, cut);
    await nothingStaged(here.userData);
    assert.equal(await stat(join(here.userData, 'restore-journal.json')).catch(() => null), null);
  }
}));

test('the reminder waits 14 days, ignores example records and can be put off', options, () => inFolder(async directory => {
  const userData = join(directory, 'user');
  const workspace = liveFolder(userData);
  const database = await registerSqlite(workspace);
  const store = await openStore(workspace, { demo: false });
  await store.update(state => { addDemoData(state, { now: new Date('2026-10-01T08:00:00Z') }); });
  assert.equal((await reminder(userData, new Date('2026-12-22T08:00:00Z'))).due, false, 'example records only');
  await store.update(state => { state.contacts.push({ id: 'real', name: 'Real Fictional', createdAt: '2026-12-01T08:00:00.000Z', phones: [], emails: [], tags: [] }); });
  database.close();
  assert.equal((await reminder(userData, new Date('2026-12-14T08:00:00Z'))).due, false);
  assert.equal((await reminder(userData, new Date('2026-12-15T09:00:00Z'))).due, true);
  await saveBackupState(userData, { snoozedUntil: '2026-12-22T09:00:00.000Z' });
  assert.equal((await reminder(userData, new Date('2026-12-16T09:00:00Z'))).due, false);
  assert.equal((await reminder(userData, new Date('2026-12-23T09:00:00Z'))).due, true);
  await saveBackupState(userData, { lastBackupAt: '2026-12-20T09:00:00.000Z', snoozedUntil: null });
  assert.equal((await reminder(userData, new Date('2026-12-30T09:00:00Z'))).due, false);
  assert.equal((await reminder(userData, new Date('2027-01-04T09:00:00Z'))).due, true);
}));

test('the page cannot choose a path, and only Just me may back up or restore', options, () => inFolder(async directory => {
  const here = await computer(directory);
  const handlers = new Map(), shown = [];
  let allow = true, saveTo = join(directory, 'chosen'), openFrom, stopped = 0;
  registerBackup({
    app: { getPath: name => name === 'userData' ? here.userData : directory, getVersion: () => appVersion },
    dialog: { showSaveDialog: async () => saveTo ? { canceled: false, filePath: saveTo } : { canceled: true },
      showOpenDialog: async () => openFrom ? { canceled: false, filePaths: [openFrom] } : { canceled: true, filePaths: [] } },
    ipcMain: { handle: (name, work) => handlers.set(name.slice('sylon:backup-'.length), work) },
    shell: { showItemInFolder: path => shown.push(path) },
    getWindow: () => null,
    allowed: () => allow,
    whileStopped: async work => { stopped++; closeSqlite(); return work(); }
  });
  const call = (name, data) => handlers.get(name)({}, data);

  allow = false;
  for (const name of handlers.keys()) assert.equal((await call(name, { password: '' })).available, false, name);
  assert.deepEqual(await readdir(directory).then(names => names.filter(name => name.startsWith('chosen'))), []);
  allow = true;

  // A path sent by the page is ignored: only the system's own windows name files.
  const made = await call('create', { destination: join(directory, 'elsewhere'), filePath: join(directory, 'elsewhere') });
  assert.equal(made.name, 'chosen.sylonbackup');
  assert.ok((await call('status')).lastBackupAt);
  assert.match((await call('restore')).error, /Choose the backup/);
  openFrom = null;
  assert.deepEqual(await call('choose'), { cancelled: true });
  assert.match((await call('open', { file: join(directory, 'chosen.sylonbackup') })).error, /Choose the backup/);
  assert.equal(stopped, 0);
  openFrom = join(directory, 'chosen.sylonbackup');
  assert.equal((await call('choose')).summary.contacts, 1);
  assert.deepEqual(await call('restore'), { restored: true });
  assert.equal(stopped, 1);
  const status = await call('status');
  assert.deepEqual(status.notice, { undo: false });
  assert.ok(status.previous.folder.startsWith('Records before restore'));
  assert.equal((await call('status')).notice, null, 'said once');
  assert.equal((await call('undo-open')).summary.contacts, 1);
  await call('discard');
  assert.match((await call('restore')).error, /Choose the backup/);
  await discardStaged(here.userData);
}));
