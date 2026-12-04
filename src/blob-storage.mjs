import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { databaseStorage } from './postgres-storage.mjs';

const keyPattern = /^[a-f0-9-]{36}$/;
function location(directory, id) {
  if (!keyPattern.test(id)) throw new Error('Invalid attachment identifier.');
  const storage = databaseStorage(directory);
  return storage && { ...storage, name: storage.prefix + '/' + id };
}
export async function readBlob(directory, id) {
  const storage = location(directory,id);
  if (!storage) return readFile(join(directory,id));
  const { database, name } = storage;
  const result = await database.query('SELECT CASE WHEN octet_length(content)<=5242880 THEN content ELSE NULL END AS content FROM sylon_private.blobs WHERE namespace=$1 AND name=$2', [database.namespace,name]);
  if (!result.rowCount) throw Object.assign(new Error('Attachment not found.'), {code:'ENOENT'});
  if(!result.rows[0].content)throw new Error('This attachment exceeds the pilot size limit.');
  return result.rows[0].content;
}
export async function writeBlob(directory,id,bytes) {
  const storage = location(directory,id);
  if (!storage) { await mkdir(directory,{recursive:true,mode:0o700}); return writeFile(join(directory,id),bytes,{flag:'wx',mode:0o600}); }
  const {database,name} = storage;
  await database.query('INSERT INTO sylon_private.blobs(namespace,name,content) VALUES($1,$2,$3)',[database.namespace,name,bytes]);
}
export async function removeBlob(directory,id) {
  const storage = location(directory,id);
  if (!storage) return rm(join(directory,id),{force:true});
  const {database,name} = storage;
  await database.query('DELETE FROM sylon_private.blobs WHERE namespace=$1 AND name=$2',[database.namespace,name]);
}
