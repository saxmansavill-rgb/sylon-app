import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { databaseStorage } from './postgres-storage.mjs';

// Listing photos and deal PDFs: a file per attachment in the data folder (demo, desktop), a row in
// sylon_private.blobs (hosted), or an object in Supabase Storage when the hosted database has file storage
// turned on (see object-storage.mjs). Files saved in the database before that are still read from there.
const keyPattern = /^[a-f0-9-]{36}$/;
function location(directory, id) {
  if (!keyPattern.test(id)) throw new Error('Invalid attachment identifier.');
  const storage = databaseStorage(directory);
  if (!storage) return null;
  const { database, prefix } = storage;
  return { database, name: prefix + '/' + id, files: database.files, object: [database.namespace, prefix, id].filter(Boolean).join('/') };
}
export async function readBlob(directory, id) {
  const storage = location(directory,id);
  if (!storage) return readFile(join(directory,id));
  if (storage.files) {
    try { return await storage.files.get(storage.object); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const { database, name } = storage;
  const result = await database.query('SELECT CASE WHEN octet_length(content)<=5242880 THEN content ELSE NULL END AS content FROM sylon_private.blobs WHERE namespace=$1 AND name=$2', [database.namespace,name]);
  if (!result.rowCount) throw Object.assign(new Error('Attachment not found.'), {code:'ENOENT'});
  if(!result.rows[0].content)throw new Error('This attachment exceeds the pilot size limit.');
  return result.rows[0].content;
}
export async function writeBlob(directory,id,bytes,contentType='application/octet-stream') {
  const storage = location(directory,id);
  if (!storage) { await mkdir(directory,{recursive:true,mode:0o700}); return writeFile(join(directory,id),bytes,{flag:'wx',mode:0o600}); }
  if (storage.files) return storage.files.put(storage.object, bytes, contentType);
  const {database,name} = storage;
  await database.query('INSERT INTO sylon_private.blobs(namespace,name,content) VALUES($1,$2,$3)',[database.namespace,name,bytes]);
}
export async function removeBlob(directory,id) {
  const storage = location(directory,id);
  if (!storage) return rm(join(directory,id),{force:true});
  if (storage.files) await storage.files.remove(storage.object);
  const {database,name} = storage;
  await database.query('DELETE FROM sylon_private.blobs WHERE namespace=$1 AND name=$2',[database.namespace,name]);
}
// A short-lived signed link to the file when it is in file storage; null when it is a local file or a database
// row, which the server sends itself.
export async function blobLink(directory, id, options) {
  const storage = location(directory,id);
  if (!storage?.files) return null;
  try { return await storage.files.link(storage.object, options); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
