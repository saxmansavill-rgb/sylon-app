import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Versioned schema changes in src/migrations/<engine>/NNNN-name.sql, applied in file-name order. Each is
// recorded once by its file name (without .sql); applied files must never be edited, only followed.
export async function migrationFiles(engine) {
  const directory = join(fileURLToPath(new URL('./migrations/', import.meta.url)), engine);
  const names = (await readdir(directory)).filter(name => /^\d{4}-[a-z0-9-]+\.sql$/.test(name)).sort();
  return Promise.all(names.map(async name => ({ id: name.slice(0, -'.sql'.length), sql: await readFile(join(directory, name), 'utf8') })));
}
