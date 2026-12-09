// Lists backups and restores one (see docs/pilot-operations.md). Run from a computer whose env file holds the
// server's settings. Nothing changes without --yes.
//   node --env-file=.env.staging scripts/restore-backup.mjs                      list backups
//   node --env-file=.env.staging scripts/restore-backup.mjs <id>                 compare the platform database with backup <id>
//   node --env-file=.env.staging scripts/restore-backup.mjs <id> --yes           replace its rows with the backup (server stopped)
//   ... <id> --database team-<workspaceId> [--yes]                               a team database instead
//   ... <id> --files [--yes]                                                     copy missing photos and PDFs back
//   --to-env NAME   read the target database URL from environment variable NAME instead of DATABASE_URL
//                   (for a team: instead of the URL saved in the platform registry)
import { backupStorage, backupStorageSettings } from '../src/backup-storage.mjs';
import { listBackups, readManifest, restoreDatabase, restoreFiles, teamDatabaseUrl } from '../src/backups.mjs';
import { trustExtraCertificates } from '../src/extra-certificates.mjs';

trustExtraCertificates();

const args = process.argv.slice(2);
const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const id = args.find(arg => /^\d{4}-\d\d-\d\dT[0-9-]+Z$/.test(arg));
const apply = args.includes('--yes');
const settings = backupStorageSettings();
if (!settings) throw new Error('Set the SYLON_BACKUP_* settings first (see docs/pilot-operations.md).');

if (!id) {
  const storage = backupStorage(settings);
  const runs = await listBackups(storage);
  if (!runs.length) console.log('No backups yet.');
  for (const run of runs) {
    if (!run.complete) { console.log(`${run.id}  unfinished (no manifest)`); continue; }
    const manifest = await readManifest(storage, run.id);
    console.log(`${run.id}  ${manifest.status}  ${manifest.databases.map(database => database.name).join(', ')}  files ${manifest.files?.count ?? 0}  ${(run.bytes / 1048576).toFixed(1)} MB`);
  }
} else if (args.includes('--files')) {
  await restoreFiles({ id, apply });
} else {
  const source = option('--database') ?? 'platform';
  const variable = option('--to-env');
  let connectionString = variable ? process.env[variable] : source === 'platform' ? process.env.DATABASE_URL : await teamDatabaseUrl(process.env, source.replace(/^team-/, ''));
  if (!connectionString) throw new Error(variable ? `${variable} is not set.` : 'DATABASE_URL is not set.');
  await restoreDatabase({ id, source, connectionString, apply });
}
