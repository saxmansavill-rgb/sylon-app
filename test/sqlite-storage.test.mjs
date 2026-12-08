import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { closeSqlite, registerSqlite, sqliteFile, sqliteHasStore } from '../src/sqlite-storage.mjs';
import { openJsonStore } from '../src/store.mjs';

const supported = await import('node:sqlite').then(() => true, () => false);

async function folder(run) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-sqlite-'));
  try { await run(directory); } finally { closeSqlite(); await rm(directory, { recursive: true, force: true }); }
}

test('a desktop JSON workspace converts to SQLite once, keeps the JSON as a backup and reopens in order', { skip: !supported }, () => folder(async directory => {
  const legacy = { leads: [{ id: 'l2', name: 'Second' }, { id: 'l1', name: 'First' }], tags: ['a'], rules: { round: true } };
  await writeFile(join(directory, 'workspace.json'), JSON.stringify(legacy));
  const database = await registerSqlite(directory);
  const store = await openJsonStore(directory, 'workspace', () => ({ leads: [] }));
  assert.deepEqual(store.snapshot(), legacy);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'workspace.pre-sqlite.json'), 'utf8')), legacy);
  await assert.rejects(readFile(join(directory, 'workspace.json')), { code: 'ENOENT' });
  const converted = database.db.prepare('SELECT converted_at FROM store_meta WHERE name=?').get('workspace');
  assert.ok(converted.converted_at);

  await store.update(state => { state.leads.unshift({ id: 'l3', name: 'Third' }); state.leads[2].name = 'Renamed'; });
  const stamps = database.db.prepare('SELECT id,updated_at FROM records WHERE name=? ORDER BY updated_at DESC,id').all('workspace');
  assert.deepEqual(stamps.filter(row => row.updated_at === stamps[0].updated_at).map(row => row.id).sort(), ['l1', 'l3']);
  database.db.prepare('UPDATE store_meta SET version=version+1 WHERE name=?').run('workspace');
  await assert.rejects(store.update(state => { state.tags.push('b'); }), { status: 409 });
  assert.deepEqual(store.snapshot().tags, ['a'], 'a failed write keeps the saved state in memory');

  closeSqlite();
  await registerSqlite(directory);
  const reopened = await openJsonStore(directory, 'workspace', () => ({ leads: ['wrong seed'] }));
  assert.deepEqual(reopened.snapshot().leads.map(row => [row.id, row.name]), [['l3', 'Third'], ['l2', 'Second'], ['l1', 'Renamed']]);
  assert.deepEqual(reopened.snapshot().tags, ['a']);
}));

test('stores in sub-folders share the data folder’s SQLite file and migrations run once', { skip: !supported }, () => folder(async directory => {
  const database = await registerSqlite(directory);
  const team = await openJsonStore(join(directory, 'workspaces', 'team'), 'workspace', () => ({ contacts: [{ id: 'c1', name: 'Fictional' }] }));
  const accounts = await openJsonStore(join(directory, 'pilot'), 'accounts', () => ({ accounts: [] }));
  await accounts.update(state => { state.accounts.push({ id: 'a1' }); });
  assert.deepEqual(team.snapshot().contacts.map(row => row.id), ['c1']);
  const names = database.db.prepare('SELECT name FROM store_meta ORDER BY name').all().map(row => row.name);
  assert.deepEqual(names, ['pilot/accounts', 'workspaces/team/workspace']);
  assert.deepEqual(database.db.prepare('SELECT id FROM migrations').all().map(row => row.id), ['0001-records']);
  await assert.rejects(readFile(join(directory, 'workspaces', 'team', 'workspace.json')), { code: 'ENOENT' });
  await readFile(join(directory, sqliteFile));
  // The desktop app checks for a saved local workspace this way before starting it.
  assert.equal(await sqliteHasStore(directory, 'workspaces/team/workspace'), true);
  assert.equal(await sqliteHasStore(directory, 'workspace'), false);
  assert.equal(await sqliteHasStore(join(directory, 'pilot'), 'accounts'), false);
}));
