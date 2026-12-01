import { app, autoUpdater as nativeUpdater, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell, utilityProcess } from 'electron';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { assertUpdateConfig, prepareStartupUpdate } from './updates.mjs';
import { readWorkspaceAsset, workspaceContentSecurity } from '../src/workspace-assets.mjs';

const scheme = 'sylon';
const address = scheme + '://workspace/';
const desktopKey = randomBytes(32).toString('hex');
let window;
let backend;
let ready;
let stopping = false;
let startupWindow;
let updateStatus = { state: 'not-configured', message: 'Automatic updates start with the signed release channel.' };
let firstWindow = true;

protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);
app.setName(app.isPackaged ? 'Sylon Systems' : 'Sylon Systems Dev');

function isWorkspace(url) {
  return url.protocol === scheme + ':' && url.host === 'workspace' && !url.username && !url.password;
}

function startBackend() {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(join(app.getAppPath(), 'src', 'server.mjs'), [], {
      serviceName: 'Sylon Workspace',
      env: { PORT: '0', SYLON_MODE: 'desktop', SYLON_DESKTOP_KEY: desktopKey,
        SYLON_DATA_DIR: join(app.getPath('userData'), 'workspace'), SYLON_APP_VERSION: app.getVersion(),
        SYLON_UPDATE_STATE: updateStatus.state, SYLON_UPDATE_REASON: updateStatus.message }
    });
    backend = child;
    const timeout = setTimeout(() => reject(new Error('Workspace startup timed out.')), 15_000);
    child.once('message', ({ port }) => {
      clearTimeout(timeout);
      resolve('http://127.0.0.1:' + port);
    });
    child.once('exit', () => {
      clearTimeout(timeout);
      backend = undefined;
      if (!stopping) {
        reject(new Error('Workspace process exited.'));
        if (window && !window.isDestroyed()) showFailure();
      }
    });
  });
}

function workspaceProtocol(startup) {
  return async request => {
    const url = new URL(request.url);
    if (!isWorkspace(url)) return new Response(null, { status: 404 });
    const headers = new Headers({ 'X-Sylon-Desktop-Key': desktopKey });
    for (const name of ['Accept', 'Content-Type', 'Idempotency-Key', 'If-Match']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const requestOrigin = request.headers.get('Origin');
    if (requestOrigin !== null && requestOrigin !== address.slice(0, -1)) return new Response(null, { status: 403 });
    try {
      const asset = request.method === 'GET' && await readWorkspaceAsset(url.pathname);
      if (asset) return new Response(asset.body, { headers: {
        ...asset.headers, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': workspaceContentSecurity
      } });
      const origin = await startup;
      const target = new URL(origin);
      target.pathname = url.pathname;
      target.search = url.search;
      if (requestOrigin !== null) headers.set('Origin', origin);
      const options = { method: request.method, headers, redirect: 'error', signal: request.signal };
      if (request.body) Object.assign(options, { body: request.body, duplex: 'half' });
      return await fetch(target, options);
    } catch {
      return Response.json({ error: 'The local workspace is unavailable. Reopen Sylon Systems to try again.' }, { status: 503 });
    }
  };
}

function openExternal(url) {
  if (url.protocol === 'https:' && !url.username && !url.password) {
    void shell.openExternal(url.href).catch(() => {});
  }
}

function openWindow() {
  const mac = process.platform === 'darwin';
  const browserSession = session.fromPartition('persist:sylon-workspace');
  const chrome = mac ? { titleBarStyle: 'hiddenInset' } : {
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#000000', symbolColor: '#fefffa', height: 42 }
  };
  window = new BrowserWindow({
    ...chrome, width: 1330, height: 900, minWidth: 840, minHeight: 620, show: false,
    title: 'Sylon Systems', backgroundColor: '#000000', autoHideMenuBar: true,
    icon: join(app.getAppPath(), 'public', 'assets', 'app-512.png'),
    webPreferences: {
      session: browserSession, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
      preload: join(app.getAppPath(), 'desktop', 'launch-preload.cjs')
    }
  });
  window.on('page-title-updated', event => event.preventDefault());
  window.once('ready-to-show', () => {
    if (!window) return;
    window.show();
    window.webContents.send('sylon-window-shown');
    if (startupWindow) { const previous = startupWindow; startupWindow = undefined; previous.destroy(); }
    ipcMain.removeHandler('sylon:startup-status');
  });
  window.on('closed', () => { window = undefined; });
  window.webContents.on('will-navigate', (event, destination) => {
    const url = new URL(destination);
    if (isWorkspace(url)) return;
    event.preventDefault();
    openExternal(url);
  });
  window.webContents.setWindowOpenHandler(({ url: destination }) => {
    const url = new URL(destination);
    if (isWorkspace(url)) void window.loadURL(url.href).catch(showFailure);
    else openExternal(url);
    return { action: 'deny' };
  });
  const initialAddress = firstWindow ? address + '?launch' : address;
  firstWindow = false;
  void window.loadURL(initialAddress).catch(showFailure);
}

function showFailure() {
  if (stopping) return;
  stopping = true;
  dialog.showErrorBox('Couldn’t open Sylon Systems', 'Your workspace files are still on this computer. Close and reopen the app to try again.');
  app.quit();
}

function showUpdateStatus(status) {
  updateStatus = status;
  if (startupWindow && !startupWindow.isDestroyed()) startupWindow.webContents.send('sylon:startup-status', status);
}

async function checkStartupUpdate() {
  const metadata = JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8'));
  if (app.isPackaged && metadata.sylonUpdates?.enabled === true && ['darwin', 'win32'].includes(process.platform)) {
    startupWindow = new BrowserWindow({
      width: 600, height: 460, resizable: false, maximizable: false, show: false,
      title: 'Sylon Systems', backgroundColor: '#000000', autoHideMenuBar: true,
      webPreferences: { preload: join(app.getAppPath(), 'desktop/startup-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false }
    });
    ipcMain.handle('sylon:startup-status', event => {
      if (event.sender !== startupWindow?.webContents) return undefined;
      return updateStatus;
    });
    startupWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    startupWindow.webContents.on('will-navigate', event => event.preventDefault());
    startupWindow.once('ready-to-show', () => startupWindow?.show());
    startupWindow.on('closed', () => { startupWindow = undefined; if (!ready && !stopping) app.quit(); });
    await startupWindow.loadFile(join(app.getAppPath(), 'desktop/startup.html'));
  }
  updateStatus = await prepareStartupUpdate({
    packaged: app.isPackaged, platform: process.platform, currentVersion: app.getVersion(),
    release: metadata.sylonUpdates, onStatus: showUpdateStatus,
    loadUpdater: async () => {
      const yaml = await import('js-yaml');
      const installedConfig = yaml.load(await readFile(join(process.resourcesPath, 'app-update.yml'), 'utf8'));
      assertUpdateConfig(installedConfig, metadata.sylonUpdates, process.platform);
      const imported = await import('electron-updater');
      return imported.autoUpdater ?? imported.default.autoUpdater;
    },
    stageMacUpdate: signal => new Promise((resolve, reject) => {
      const cleanup = () => {
        nativeUpdater.off('update-downloaded', downloaded);
        nativeUpdater.off('error', failed);
        signal.removeEventListener('abort', cancelled);
      };
      const downloaded = () => { cleanup(); resolve(); };
      const failed = error => { cleanup(); reject(error); };
      const cancelled = () => failed(new Error('Native update verification was cancelled.'));
      nativeUpdater.once('update-downloaded', downloaded);
      nativeUpdater.once('error', failed);
      signal.addEventListener('abort', cancelled, { once: true });
      if (signal.aborted) return cancelled();
      try { nativeUpdater.checkForUpdates(); } catch (error) { failed(error); }
    })
  });
  if (updateStatus.state === 'installing') {
    // A successful installer quits the process. If it cannot restart (for
    // example a read-only application location), keep the current app usable.
    await new Promise(resolve => setTimeout(resolve, 5_000));
    showUpdateStatus({ state: 'error', message: 'The update could not restart Sylon. Opening your installed version; Sylon will try again next launch.' });
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    if (window) { window.show(); window.focus(); }
    else if (startupWindow) { startupWindow.show(); startupWindow.focus(); }
    else if (ready) openWindow();
  });
  app.whenReady().then(async () => {
    await checkStartupUpdate();
    if (stopping) return;
    const startup = startBackend();
    void startup.catch(showFailure);
    const browserSession = session.fromPartition('persist:sylon-workspace');
    browserSession.protocol.handle(scheme, workspaceProtocol(startup));
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    browserSession.setPermissionCheckHandler(() => false);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { role: 'fileMenu' }, { role: 'editMenu' },
      { label: 'View', submenu: [
        { role: 'reload' }, { type: 'separator' },
        { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }
      ] },
      { role: 'windowMenu' }
    ]));
    ready = true;
    openWindow();
  }).catch(showFailure);
  app.on('activate', () => { if (ready && !window) openWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', event => {
    if (!backend) { stopping = true; return; }
    event.preventDefault();
    if (stopping && !ready) { backend.kill(); return; }
    stopping = true;
    const child = backend;
    const timeout = setTimeout(() => child.kill(), 3000);
    child.once('exit', () => { clearTimeout(timeout); app.quit(); });
    child.postMessage('shutdown');
  });
}
