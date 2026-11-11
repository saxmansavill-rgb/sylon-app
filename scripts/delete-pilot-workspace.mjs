import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const [workspaceId, confirmation] = process.argv.slice(2);
const dataDirectory = process.env.SYLON_DATA_DIR;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
if (!idPattern.test(workspaceId ?? '') || confirmation !== '--offline-confirm' || !dataDirectory) {
  console.error('Stop the pilot server. Set SYLON_DATA_DIR and run with the workspace UUID and --offline-confirm.');
  process.exitCode = 1;
} else {
  try {
    const pilot = join(resolve(dataDirectory), 'pilot');
    const workspaces = join(pilot, 'workspaces');
    const registry = join(pilot, 'accounts.json');
    for (const directory of [pilot, workspaces]) {
      const entry = await lstat(directory).catch(error => {
        if (directory === workspaces && error.code === 'ENOENT') return null;
        throw error;
      });
      if (entry && !entry.isDirectory()) throw new Error('The pilot data path must be a directory.');
    }
    if (!(await lstat(registry)).isFile()) throw new Error('The account registry must be a regular file.');
    const state = JSON.parse(await readFile(registry, 'utf8'));
    const account = state.accounts.find(row => row.workspaceId === workspaceId);
    if (!account?.revokedAt) throw new Error('Revoke the account and stop the server before deleting its workspace.');
    const target = join(workspaces, workspaceId);
    const targetEntry = await lstat(target).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (targetEntry && !targetEntry.isDirectory()) throw new Error('The workspace data path must be a directory.');
    await rm(target, { recursive: true, force: true });
    const tombstone = { id: account.id, workspaceId, revokedAt: account.revokedAt, deletedAt: account.deletedAt ?? new Date().toISOString() };
    state.accounts = state.accounts.map(row => row === account ? tombstone : row);
    state.sessions = state.sessions.filter(row => row.accountId !== account.id);
    state.invites = state.invites.filter(row => row.email !== account.email);
    const temporary = join(pilot, 'accounts.delete.tmp');
    await writeFile(temporary, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, registry);
    console.log('Workspace deleted. Remove its Meta configuration and expire affected backups under the retention policy.');
  } catch (error) {
    console.error('Workspace deletion failed.', error.code ?? error.message);
    process.exitCode = 1;
  }
}
