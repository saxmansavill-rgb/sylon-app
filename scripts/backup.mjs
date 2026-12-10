// Runs one backup now, from a computer whose env file holds the server's settings (see docs/pilot-operations.md):
//   node --env-file=.env.staging scripts/backup.mjs
// --check-in also reports the run to the Sentry Crons monitor, like the nightly run does.
import { trustExtraCertificates } from '../src/extra-certificates.mjs';

trustExtraCertificates();
if (process.argv.includes('--check-in')) process.env.SYLON_BACKUP_CHECK_IN = '1';
else process.env.SYLON_BACKUP_CHECK_IN = '0';
await import('../src/backup-job.mjs');
