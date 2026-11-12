import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { normalizeContacts } from '../src/contacts.mjs';

const root = process.argv[2] ?? process.env.SYLON_DATA_DIR;
if (!root) {
  console.error('Pass the path to a copy of the Sylon data directory.');
  process.exitCode = 1;
} else {
  try {
    const directory = resolve(root);
    const pilot = join(directory, 'pilot', 'workspaces');
    const entries = await readdir(pilot, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const candidates = [['local', directory], ...entries.filter(entry => entry.isDirectory())
      .map(entry => [entry.name, join(pilot, entry.name)])];
    const workspaces = [];
    for (const [id, path] of candidates) {
      const raw = await readFile(join(path, 'workspace.json'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (raw === null) continue;
      const data = JSON.parse(raw);
      const existingPeople = data.contacts?.length ?? 0;
      normalizeContacts(data);
      const names = new Map();
      for (const row of data.contacts) {
        const key = row.name.trim().toLowerCase();
        names.set(key, (names.get(key) ?? 0) + 1);
      }
      workspaces.push({
        workspace: id, listings: data.listings.length, conversations: data.conversations.length,
        whatsappThreads: data.whatsappThreads?.length ?? 0, activity: data.activity?.length ?? 0,
        appointments: data.calendar?.length ?? 0, newPeople: data.contacts.length - existingPeople,
        repeatedNamesToReview: [...names.values()].filter(count => count > 1).length
      });
    }
    console.log(JSON.stringify({ workspaces }, null, 2));
  } catch (error) {
    console.error('Could not preview the workspace migration.', error.code ?? error.name);
    process.exitCode = 1;
  }
}
