// Test helper (no tests of its own): reads or replaces what a store saved, whichever local layout its folder
// uses — a JSON file per store, or the data folder's SQLite file (desktop, or SYLON_STORAGE=sqlite) — so the
// same assertions run against both.
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { registerSqlite, sqliteFile, sqliteStorage } from '../src/sqlite-storage.mjs';
import { openJsonStore } from '../src/store.mjs';

const exists = path => access(path).then(() => true, () => false);

async function withStore(directory, name, work) {
  const registered = sqliteStorage(directory);
  if (!registered) {
    const file = await storedFile(directory, name);
    if (file.endsWith(sqliteFile)) await registerSqlite(dirname(file));
  }
  try {
    const store = await openJsonStore(directory, name, () => { throw new Error('Nothing is saved for ' + name + ' in ' + directory); });
    return await work(store);
  } finally {
    // Close a SQLite file this helper opened, so the server can be restarted and the folder removed.
    if (!registered) sqliteStorage(directory)?.database.close();
  }
}

export async function readStored(directory, name) {
  try { return JSON.parse(await readFile(join(directory, name + '.json'), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return withStore(directory, name, store => structuredClone(store.snapshot())); // saved records are frozen; tests get a copy
}

// The saved value as JSON text, for checks that a secret was never written.
export async function readStoredText(directory, name) {
  try { return await readFile(join(directory, name + '.json'), 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return JSON.stringify(await readStored(directory, name));
}

// Replaces a store's saved value (with no server running on the folder).
export async function writeStored(directory, name, state) {
  const file = join(directory, name + '.json');
  if (await exists(file)) return writeFile(file, JSON.stringify(state));
  await withStore(directory, name, store => store.update(current => {
    for (const key of Object.keys(current)) delete current[key];
    Object.assign(current, structuredClone(state));
  }));
}

// The file that holds a store's data on disk.
export async function storedFile(directory, name) {
  const file = join(directory, name + '.json');
  if (await exists(file)) return file;
  for (let folder = resolve(directory); ; folder = dirname(folder)) {
    if (await exists(join(folder, sqliteFile))) return join(folder, sqliteFile);
    if (dirname(folder) === folder) return file;
  }
}

// Makes the next save of a store fail: the JSON layout cannot create its temporary file; in SQLite another
// connection holds the write lock until the server stops waiting (5 s).
export async function blockWrites(directory, name) {
  const file = await storedFile(directory, name);
  if (file.endsWith('.json')) {
    const temporary = join(directory, name + '.tmp');
    await mkdir(temporary);
    return { release: () => rm(temporary, { recursive: true }) };
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('BEGIN IMMEDIATE');
  return { async release() { db.exec('ROLLBACK'); db.close(); } };
}
