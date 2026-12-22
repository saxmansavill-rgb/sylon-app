// The desktop side of back up and restore. The page asks; only this process chooses and reads paths, through the
// system's own file windows. Works for "Just me" only.
import { access } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createBackup, defaultName, discardStaged, extension, liveFolder, peekBackup, plainError, readBackupState, reminder,
  saveBackupState, stagePrevious, stageRestore, swapStaged } from './backup.mjs';

const filters = [{ name: 'Sylon backup', extensions: [extension] }, { name: 'All files', extensions: ['*'] }];
const password = data => typeof data?.password === 'string' && data.password.length <= 200 ? data.password : '';

export function registerBackup({ app, dialog, ipcMain, shell, getWindow, allowed, whileStopped }) {
  const userData = () => app.getPath('userData');
  let busy = false;
  let chosen;       // the backup file the person picked
  let staged = false; // an unpacked backup is waiting to be confirmed
  let lastSaved;    // where the last backup went, for "Show in folder"

  // One action at a time, only from the Just me workspace page.
  const handle = (channel, action, work) => ipcMain.handle(channel, async (event, data) => {
    if (!allowed(event)) return { available: false, error: 'Backups here are for Just me.' };
    if (busy) return { error: 'Sylon is still busy with your backup.' };
    busy = true;
    try { return await work(data); }
    catch (error) {
      if (!error.message || error.code) console.error('Backup step failed.', error.code ?? error.name);
      return { error: plainError(error, action) };
    } finally { busy = false; }
  });

  ipcMain.handle('sylon:backup-status', async event => {
    if (!allowed(event)) return { available: false };
    try {
      const state = await readBackupState(userData());
      if (state.notice) await saveBackupState(userData(), { notice: null });
      return { available: true, ...await reminder(userData()), notice: state.notice ?? null, previous: state.previous ?? null };
    } catch (error) { console.error('The backup status could not be read.', error.code ?? error.name); return { available: true, due: false, lastBackupAt: null }; }
  });

  handle('sylon:backup-create', 'backup', async data => {
    const state = await readBackupState(userData());
    const folder = state.folder ?? app.getPath('documents');
    const choice = await dialog.showSaveDialog(getWindow(), { title: 'Back up my records', defaultPath: join(folder, defaultName()), filters,
      properties: ['createDirectory', 'showOverwriteConfirmation'] });
    if (choice.canceled || !choice.filePath) return { cancelled: true };
    let destination = choice.filePath;
    if (!destination.toLowerCase().endsWith('.' + extension)) {
      destination += '.' + extension;
      // The system's window asked about the name as typed, not about this one.
      if (await access(destination).then(() => true, () => false)) return { error: 'A backup with that name is already there. Pick it in the list to replace it, or use another name.' };
    }
    const summary = await createBackup({ workspace: liveFolder(userData()), destination, password: password(data), appVersion: app.getVersion() });
    lastSaved = destination;
    await saveBackupState(userData(), { lastBackupAt: summary.created, snoozedUntil: null, folder: join(destination, '..') });
    return { saved: true, name: basename(destination), ...summary };
  });

  const unpack = async secret => {
    staged = false;
    const summary = await stageRestore({ userData: userData(), file: chosen, password: secret, appVersion: app.getVersion() });
    staged = { created: summary.created };
    return { summary, name: basename(chosen) };
  };

  handle('sylon:backup-choose', 'restore', async () => {
    const choice = await dialog.showOpenDialog(getWindow(), { title: 'Restore from a backup', filters, properties: ['openFile'] });
    if (choice.canceled || !choice.filePaths[0]) return { cancelled: true };
    chosen = choice.filePaths[0];
    staged = false;
    await discardStaged(userData());
    const info = await peekBackup(chosen, { appVersion: app.getVersion() });
    return info.protected ? { needsPassword: true, name: basename(chosen) } : unpack('');
  });

  handle('sylon:backup-open', 'restore', async data => chosen ? unpack(password(data)) : { error: 'Choose the backup again.' });

  handle('sylon:backup-undo-open', 'restore', async () => {
    const { previous } = await readBackupState(userData());
    if (!previous?.folder) return { error: 'There is no restore to undo.' };
    staged = false;
    const summary = await stagePrevious({ userData: userData(), previous: previous.folder });
    staged = { undo: true };
    return { summary: { ...summary, created: previous.at } };
  });

  handle('sylon:backup-discard', 'restore', async () => {
    chosen = undefined;
    staged = false;
    await discardStaged(userData());
    return {};
  });

  handle('sylon:backup-restore', 'restore', async () => {
    if (!staged) return { error: 'Choose the backup again.' };
    const { created, undo } = staged;
    const { previous } = await whileStopped(() => swapStaged(userData()));
    staged = false;
    chosen = undefined;
    // The records are in place. Remembering what happened must not turn that into a failure.
    await saveBackupState(userData(), { previous: { folder: previous, at: new Date().toISOString() }, notice: { undo: Boolean(undo) },
      firstRealAt: null, snoozedUntil: null, ...(created ? { lastBackupAt: created } : {}) })
      .catch(error => console.error('The restore could not be noted.', error.code ?? error.name));
    return { restored: true };
  });

  handle('sylon:backup-snooze', 'backup', async () => {
    await saveBackupState(userData(), { snoozedUntil: new Date(Date.now() + 7 * 86_400_000).toISOString() });
    return {};
  });

  handle('sylon:backup-show', 'backup', async data => {
    if (data?.what === 'previous') {
      const { previous } = await readBackupState(userData());
      if (previous?.folder) shell.showItemInFolder(join(userData(), previous.folder));
    } else if (lastSaved) shell.showItemInFolder(lastSaved);
    return {};
  });
}
