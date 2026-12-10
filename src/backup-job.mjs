// One backup run in its own process (started nightly by scheduleBackups, or by scripts/backup.mjs). With
// SYLON_BACKUP_CHECK_IN=1 it checks in to Sentry Crons, so a missed or failed night raises an alert.
import { readFile } from 'node:fs/promises';
import { backupSchedule, monitorSlug, runBackup } from './backups.mjs';
import { errorReporter } from './error-reports.mjs';

const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const reports = errorReporter({ release: version });
const checkIn = process.env.SYLON_BACKUP_CHECK_IN === '1' && reports.enabled;
const started = Date.now();
const id = checkIn ? await reports.checkIn({ slug: monitorSlug, status: 'in_progress', schedule: backupSchedule, maxRuntime: 120,
  // Production on Render Free sleeps; the 30-minute uptime check wakes it, so the run can start up to ~35 minutes late.
  margin: 60 }) : undefined;
let code = 0;
try {
  const result = await runBackup({ version, log: line => console.log('Backup: ' + line) });
  console.log(`Backup ${result.id} finished: ${result.status}. Removed ${result.pruned.runs.length} old run(s) and ${result.pruned.files} unused file(s).`);
  if (result.errors.length) {
    code = 1;
    reports.capture(new Error('Backup finished with problems: ' + result.errors.map(problem => problem.database ?? 'files').join(', ')), { source: 'backup' });
  }
} catch (error) {
  code = 1;
  console.error('Backup failed: ' + error.message);
  reports.capture(error, { source: 'backup' });
}
if (checkIn) await reports.checkIn({ slug: monitorSlug, status: code ? 'error' : 'ok', id, duration: (Date.now() - started) / 1000 });
await reports.flush(5000);
process.exit(code);
