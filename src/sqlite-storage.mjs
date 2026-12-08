import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { migrationFiles } from './migrations.mjs';
import { committedStore } from './committed-store.mjs';
import { initialPositions, joinState, planChanges, rowCounts, splitState, trackSaved } from './record-layout.mjs';

// Desktop storage: one SQLite file (sylon.sqlite) per registered data folder, holding every store below it
// in the record layout. Stores saved by earlier versions as <name>.json are converted on first open and the
// JSON file is kept beside it as <name>.pre-sqlite.json.
export const sqliteFile = 'sylon.sqlite';
const registrations = new Map();
let sqliteModule;
async function loadSqlite() {
  if (sqliteModule === undefined) {
    try { sqliteModule = await import('node:sqlite'); } catch { sqliteModule = null; }
  }
  return sqliteModule;
}
const exists = path => access(path).then(() => true, () => false);

export function sqliteStorage(directory) {
  for (const database of [...registrations.values()].sort((a, b) => b.directory.length - a.directory.length)) {
    const path = relative(database.directory, resolve(directory));
    if (path === '..' || path.startsWith('..' + sep) || path.startsWith(sep) || /^[a-zA-Z]:/.test(path)) continue;
    return { database, prefix: path.split(sep).join('/') };
  }
  return null;
}

// Opens (creating if needed) the SQLite file for a data folder. Returns null when this runtime has no
// node:sqlite and the folder has never used it, so the caller keeps the JSON files.
export async function registerSqlite(directory) {
  const root = resolve(directory);
  if (registrations.has(root)) return registrations.get(root);
  const file = join(root, sqliteFile);
  const sqlite = await loadSqlite();
  if (!sqlite) {
    if (await exists(file)) throw new Error('This Sylon data folder uses SQLite, which this runtime cannot open. Update Sylon Systems.');
    return null;
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  await writeFile(file, '', { flag: 'a', mode: 0o600 }); // owner-only, like the JSON files it replaces
  const db = new sqlite.DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec('CREATE TABLE IF NOT EXISTS migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(db.prepare('SELECT id FROM migrations').all().map(row => row.id));
  for (const migration of await migrationFiles('sqlite')) {
    if (applied.has(migration.id)) continue;
    transaction(db, () => {
      db.exec(migration.sql);
      db.prepare('INSERT INTO migrations(id,applied_at) VALUES(?,?)').run(migration.id, new Date().toISOString());
    });
  }
  const database = { directory: root, db, stores: new Map(), close() { if (registrations.get(root) !== database) return; registrations.delete(root); db.close(); } };
  registrations.set(root, database);
  return database;
}

// Whether a data folder's SQLite file holds a store, without registering the folder.
export async function sqliteHasStore(directory, name) {
  const file = join(resolve(directory), sqliteFile);
  const sqlite = await loadSqlite();
  if (!sqlite || !await exists(file)) return false;
  const db = new sqlite.DatabaseSync(file);
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='store_meta'").get()
      && db.prepare('SELECT 1 FROM store_meta WHERE name=?').get(name));
  } finally { db.close(); }
}

export function closeSqlite() { for (const database of [...registrations.values()]) database.close(); }

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw error; }
}

function loadStore(db, name) {
  const meta = db.prepare('SELECT value,version FROM store_meta WHERE name=?').get(name);
  if (!meta) return null;
  const rows = new Map(); const positions = new Map();
  for (const row of db.prepare('SELECT collection,id,position,value FROM records WHERE name=? ORDER BY collection,position,id').all(name)) {
    if (!rows.has(row.collection)) { rows.set(row.collection, []); positions.set(row.collection, new Map()); }
    rows.get(row.collection).push(JSON.parse(row.value));
    positions.get(row.collection).set(row.id, row.position);
  }
  return { state: joinState(JSON.parse(meta.value), rows), version: Number(meta.version), positions };
}

function writeRows(db, name, rows) {
  const upsert = db.prepare(`INSERT INTO records(name,collection,id,position,value,updated_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(name,collection,id) DO UPDATE SET position=excluded.position,value=excluded.value,updated_at=excluded.updated_at`);
  const now = new Date().toISOString();
  for (const row of rows) upsert.run(name, row.collection, row.id, row.position, row.text, now);
}

async function createStore(database, name, legacyFile, initial, normalize) {
  const { db } = database;
  let legacy = null;
  try { legacy = JSON.parse(await readFile(legacyFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  // An earlier version's JSON is copied as saved (it is normalized in memory on load); a new store saves its
  // normalized seed.
  const state = legacy ?? initial();
  if (!legacy) normalize(state);
  const { meta, rows } = splitState(state);
  const expected = rowCounts(state);
  const upserts = [];
  for (const [collection, items] of rows) {
    const positions = initialPositions(items);
    for (const item of items) upserts.push({ collection, id: item.id, position: positions.get(item.id), text: JSON.stringify(item) });
  }
  transaction(db, () => {
    const created = db.prepare('INSERT INTO store_meta(name,value,converted_at) VALUES(?,?,?) ON CONFLICT DO NOTHING')
      .run(name, JSON.stringify(meta), legacy ? new Date().toISOString() : null);
    if (!created.changes) return;
    writeRows(db, name, upserts);
    const actual = Object.fromEntries(db.prepare('SELECT collection,count(*) AS rows FROM records WHERE name=? GROUP BY collection').all(name).map(row => [row.collection, Number(row.rows)]));
    for (const collection of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      if ((expected[collection] ?? 0) !== (actual[collection] ?? 0)) throw new Error('Record conversion check failed for ' + name + '/' + collection + '.');
    }
  });
  // Kept as the pre-conversion backup; it is no longer read.
  if (legacy) await rename(legacyFile, legacyFile.replace(/\.json$/, '.pre-sqlite.json'));
  return loadStore(db, name);
}

export async function openSqliteStore(database, prefix, directory, storeName, initial, normalize) {
  const name = [prefix, storeName].filter(Boolean).join('/');
  // Like the JSON files, opening again reads the current records: a cached store is reused only while no
  // other process has written since it loaded.
  if (database.stores.has(name)) {
    const cached = await database.stores.get(name).catch(() => null);
    const current = database.db.prepare('SELECT version FROM store_meta WHERE name=?').get(name);
    if (cached && current && Number(current.version) === cached.version()) return cached;
    database.stores.delete(name);
  }
  const loading = (async () => {
    const { db } = database;
    const loaded = loadStore(db, name) ?? await createStore(database, name, join(directory, storeName + '.json'), initial, normalize);
    let { version } = loaded;
    let saved;
    const store = await committedStore({ loaded: loaded.state, normalize, save(_previous, next) {
      const plan = planChanges(saved, next);
      if (!plan.changed) return;
      version = transaction(db, () => {
        const bumped = db.prepare('UPDATE store_meta SET value=CASE WHEN ? THEN ? ELSE value END,version=version+1 WHERE name=? AND version=?')
          .run(plan.metaChanged ? 1 : 0, plan.metaText, name, version);
        if (!bumped.changes) throw Object.assign(new Error('Local records changed outside this app. Restart Sylon Systems before retrying.'), { status: 409 });
        const removeCollection = db.prepare('DELETE FROM records WHERE name=? AND collection=?');
        for (const collection of plan.dropped) removeCollection.run(name, collection);
        const remove = db.prepare('DELETE FROM records WHERE name=? AND collection=? AND id=?');
        for (const row of plan.deletes) remove.run(name, row.collection, row.id);
        writeRows(db, name, plan.upserts);
        return version + 1;
      });
      plan.commit();
    } });
    saved = trackSaved(loaded.state, loaded.positions); // loaded.state is frozen now
    return { ...store, version: () => version };
  })();
  database.stores.set(name, loading);
  try { return await loading; } catch (error) { database.stores.delete(name); throw error; }
}
