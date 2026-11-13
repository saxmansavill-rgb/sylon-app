import { app, BrowserWindow, dialog, Menu, protocol, session, shell, utilityProcess } from 'electron';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readWorkspaceAsset, workspaceContentSecurity } from '../src/workspace-assets.mjs';

const scheme = 'sylon';
const address = scheme + '://workspace/';
const desktopKey = randomBytes(32).toString('hex');
let window;
let backend;
let ready;
let stopping = false;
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
        SYLON_DATA_DIR: join(app.getPath('userData'), 'workspace') }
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
    for (const name of ['Content-Type', 'Idempotency-Key', 'If-Match']) {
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
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#101113', symbolColor: '#f7f8fb', height: 42 }
  };
  window = new BrowserWindow({
    ...chrome, width: 1330, height: 900, minWidth: 840, minHeight: 620, show: false,
    title: 'Sylon Systems', backgroundColor: '#0c0d0f', autoHideMenuBar: true,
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

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    if (window) { window.show(); window.focus(); }
    else if (ready) openWindow();
  });
  app.whenReady().then(() => {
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
    if (!backend) return;
    event.preventDefault();
    if (stopping && !ready) { backend.kill(); return; }
    stopping = true;
    const child = backend;
    const timeout = setTimeout(() => child.kill(), 3000);
    child.once('exit', () => { clearTimeout(timeout); app.quit(); });
    child.postMessage('shutdown');
  });
}
