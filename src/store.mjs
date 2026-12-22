import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { normalizeContacts } from './contacts.mjs';
import { normalizeLeads } from './leads.mjs';
import { normalizeWork } from './work.mjs';
import { initWorkflows } from './workflows.mjs';
import { normalizeFeatures } from './feature-registry.mjs';
import './features.mjs';
import { localDay } from './overview.mjs';
import { databaseStorage, openPostgresStore } from './postgres-storage.mjs';
import { committedStore } from './committed-store.mjs';
import { openSqliteStore, registerSqlite, sqliteFile, sqliteStorage } from './sqlite-storage.mjs';

// With SYLON_STORAGE=sqlite, a folder inside one that already has a SQLite file uses that file, as a
// server would after registering its data folder.
async function sqliteRoot(directory) {
  for (let folder = resolve(directory); ; folder = dirname(folder)) {
    if (await access(join(folder, sqliteFile)).then(() => true, () => false)) return folder;
    if (dirname(folder) === folder) return directory;
  }
}

function dateIn(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return localDay(date);
}

function demoWorkspace() {
  const now = new Date().toISOString();
  return {
    listings: [
      { id: 'demo-1', title: '18 Kloof Street', area: 'Gardens, Cape Town', price: 3450000, status: 'Active' },
      { id: 'demo-2', title: '6 Acacia Lane', area: 'Parkhurst, Johannesburg', price: 2890000, status: 'Under offer' },
      { id: 'demo-3', title: '42 Ocean View Drive', area: 'Sea Point, Cape Town', price: 5950000, status: 'Draft' }
    ],
    whatsappThreads: [],
    conversations: [
      { id: 'demo-a', contact: 'Amara Jacobs', channel: 'WhatsApp', listingId: 'demo-1', notes: 'Asked for a Saturday viewing and whether the property has secure parking.', nextAction: 'Confirm viewing and check parking', followUp: dateIn(0), updatedAt: now },
      { id: 'demo-b', contact: 'Noah Dlamini', channel: 'Email', listingId: 'demo-2', notes: 'Requested an update on the offer and transfer timeline.', nextAction: 'Send an offer update', followUp: dateIn(2), updatedAt: now },
      { id: 'demo-c', contact: 'Mia Petersen', channel: 'Phone', listingId: 'demo-3', notes: 'Interested in the property once the listing is ready.', nextAction: '', followUp: '', updatedAt: now }
    ]
  };
}

export function openStore(directory, { demo = true } = {}) {
  const initial = demo ? demoWorkspace : () => ({ listings: [], conversations: [], whatsappThreads: [] });
  return openJsonStore(directory, 'workspace', initial, state => {
    state.whatsappThreads ??= [];
    state.calendar ??= [];
    state.notifications ??= [];
    state.notificationSettings ??= {};
    normalizeContacts(state);
    normalizeLeads(state);
    normalizeWork(state);
    initWorkflows(state);
    normalizeFeatures(state);
  });
}

// Hosted folders registered with Postgres and desktop folders registered with SQLite store one row per
// record; other folders (demo, tests) keep a JSON file per store. SYLON_STORAGE=sqlite uses SQLite for any
// folder, so the tests can run against both local layouts.
export async function openJsonStore(directory, name, initial, normalize = () => {}) {
  const storage = databaseStorage(directory);
  if (storage) return openPostgresStore(storage.database, [storage.prefix,name].filter(Boolean).join('/'), initial, normalize);
  const local = sqliteStorage(directory) ?? (process.env.SYLON_STORAGE === 'sqlite' && await registerSqlite(await sqliteRoot(directory)) ? sqliteStorage(directory) : null);
  if (local) return openSqliteStore(local.database, local.prefix, directory, name, initial, normalize);
  const file = join(directory, name + '.json');
  const temporary = join(directory, name + '.tmp');
  await mkdir(directory, { recursive: true, mode: 0o700 });

  async function save(data) {
    await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, file);
  }

  let loaded;
  try {
    loaded = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    loaded = initial();
    await save(loaded);
  }
  return committedStore({ loaded, normalize, save: (_previous, next) => save(next) });
}
