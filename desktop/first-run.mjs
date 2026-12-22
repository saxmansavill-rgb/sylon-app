// What a launch does before any workspace is chosen. "Just me" is the local workspace on this computer;
// "My agency" is the online service named in the packaged package.json (sylonServiceOrigin).
import { access, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { serverOrigin } from './connection.mjs';
import { sqliteHasStore } from '../src/sqlite-storage.mjs';

const exists = path => access(path).then(() => true, () => false);

export const onlinePartitionName = origin => 'sylon-online-' + createHash('sha256').update(origin).digest('hex').slice(0, 24);

// The build's own online service: a public address checked by the packaging script. Never a database URL or key.
export async function serviceOriginOf(appPath, options = {}) {
  try {
    const value = JSON.parse(await readFile(join(appPath, 'package.json'), 'utf8')).sylonServiceOrigin;
    return value ? serverOrigin(value, options) : null;
  } catch { return null; }
}

// 'choose': nothing on this computer says how Sylon is used, so ask.
// 'saved': follow connection.json, or open the local workspace that is already here.
// 'service': an earlier version signed in to the online service without saving a connection; keep doing that.
export async function launchChoice(userData, serviceOrigin) {
  const workspace = join(userData, 'workspace');
  if (await exists(join(userData, 'connection.json')) || await exists(join(workspace, 'workspace.json'))
    || await sqliteHasStore(workspace, 'workspace').catch(() => false)) return 'saved';
  if (serviceOrigin && await exists(join(userData, 'Partitions', onlinePartitionName(serviceOrigin)))) return 'service';
  return 'choose';
}

// Turns a choice from the screen into a connection to save.
export function chosenConnection(data, serviceOrigin) {
  if (data?.mode !== 'agency') return data;
  if (!serviceOrigin) throw new Error('This copy of Sylon has no online service. Enter your workspace address.');
  return { mode: 'online', origin: serviceOrigin };
}
