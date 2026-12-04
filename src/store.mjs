import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeContacts } from './contacts.mjs';
import { normalizeLeads } from './leads.mjs';
import { normalizeWork } from './work.mjs';
import { initWorkflows } from './workflows.mjs';
import { localDay } from './overview.mjs';
import { databaseStorage, openPostgresStore } from './postgres-storage.mjs';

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
    normalizeContacts(state);
    normalizeLeads(state);
    normalizeWork(state);
    initWorkflows(state);
  });
}

export async function openJsonStore(directory, name, initial, normalize = () => {}) {
  const storage = databaseStorage(directory);
  if (storage) return openPostgresStore(storage.database, [storage.prefix,name].filter(Boolean).join('/'), initial, normalize);
  const file = join(directory, name + '.json');
  const temporary = join(directory, name + '.tmp');
  await mkdir(directory, { recursive: true, mode: 0o700 });

  async function save(data) {
    await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, file);
  }

  let state;
  try {
    state = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = initial();
    await save(state);
  }
  normalize(state);
  let pending = Promise.resolve();

  return {
    snapshot: () => structuredClone(state),
    update(change) {
      const write = pending.then(async () => {
        const next = structuredClone(state);
        if (await change(next) === false) return structuredClone(state);
        await save(next);
        state = next;
        return structuredClone(next);
      });
      pending = write.catch(() => {});
      return write;
    }
  };
}
