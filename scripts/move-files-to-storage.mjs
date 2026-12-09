#!/usr/bin/env node
// Copies the hosted files saved in the database (sylon_private.blobs) into the Supabase Storage bucket, so every
// photo and PDF is served by signed link. It reads the same settings as the server (DATABASE_URL,
// SYLON_DATABASE_NAMESPACE and SYLON_FILE_STORAGE_*), copies only the platform namespace (teams with their own
// database keep their files there), checks each copy, and prints the counts. The database rows are kept as a
// backup unless --delete-copied is given; the server reads either place, so it can keep running meanwhile.
//
//   node --env-file=.env scripts/move-files-to-storage.mjs [--delete-copied]
import { Pool } from 'pg';
import { fileStorageSettings, supabaseFileStorage } from '../src/object-storage.mjs';
import { trustExtraCertificates } from '../src/extra-certificates.mjs';

trustExtraCertificates();

const deleteCopied = process.argv.includes('--delete-copied');
const settings = fileStorageSettings();
if (!settings) throw new Error('Set SYLON_FILE_STORAGE_URL and SYLON_FILE_STORAGE_KEY first.');
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL first.');
const namespace = process.env.SYLON_DATABASE_NAMESPACE || 'sylon';
const url = new URL(process.env.DATABASE_URL);
const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && process.env.SYLON_DATABASE_LOCAL_TEST === '1';
const pool = new Pool({ host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 5432),
  user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: decodeURIComponent(url.pathname.slice(1)),
  max: 2, connectionTimeoutMillis: 12_000, ssl: local ? false : { rejectUnauthorized: true } });

// The type a browser needs for the signed link, from the file's first bytes.
function contentType(bytes) {
  const start = bytes.subarray(0, 12);
  if (start.subarray(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
  if (start[0] === 0x89 && start.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (start[0] === 0xff && start[1] === 0xd8) return 'image/jpeg';
  if (start.subarray(0, 4).toString('latin1') === 'RIFF' && start.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (start.subarray(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  return 'application/octet-stream';
}

const files = supabaseFileStorage(settings);
const counts = { inDatabase: 0, copied: 0, alreadyInStorage: 0, failed: 0, deleted: 0 };
try {
  await files.prepare();
  const { rows } = await pool.query('SELECT name FROM sylon_private.blobs WHERE namespace=$1 ORDER BY name', [namespace]);
  counts.inDatabase = rows.length;
  for (const { name } of rows) {
    const object = [namespace, ...name.split('/')].filter(Boolean).join('/');
    try {
      const { rows: [row] } = await pool.query('SELECT content FROM sylon_private.blobs WHERE namespace=$1 AND name=$2', [namespace, name]);
      if (!row) continue;
      let stored;
      try { stored = await files.get(object); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (stored) {
        if (!stored.equals(row.content)) throw new Error('a different file is already stored as ' + object);
        counts.alreadyInStorage++;
      } else {
        await files.put(object, row.content, contentType(row.content));
        if (!(await files.get(object)).equals(row.content)) throw new Error('the stored copy of ' + object + ' does not match');
        counts.copied++;
      }
      if (deleteCopied) {
        await pool.query('DELETE FROM sylon_private.blobs WHERE namespace=$1 AND name=$2', [namespace, name]);
        counts.deleted++;
      }
    } catch (error) {
      counts.failed++;
      console.error('Could not move ' + name + ': ' + error.message);
    }
  }
} finally {
  await pool.end();
}
console.table(counts);
if (counts.failed) process.exitCode = 1;
