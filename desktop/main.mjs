import { app, autoUpdater as nativeUpdater, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, Tray, utilityProcess } from 'electron';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { access,readFile,writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readConnection,saveConnection,checkServer } from './connection.mjs';
import {googleDesktopSignIn} from './google-login.mjs';
import {openDeviceAI,validAIFrame,deviceAIOwner} from './device-ai.mjs';
import {chosenConnection,launchChoice,onlinePartitionName,serviceOriginOf} from './first-run.mjs';
import {backendOperatingEnvironment} from './backend-environment.mjs';
import { assertUpdateConfig, checkWhileOpen, prepareStartupUpdate, updateFeed } from './updates.mjs';
import { mayOpenExternally } from './external-links.mjs';
import { desktopAlerts } from './alerts.mjs';
import { registerBackup } from './backup-ipc.mjs';
import { recoverRestore } from './backup.mjs';
import { closeSqlite } from '../src/sqlite-storage.mjs';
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
let releaseMetadata;
let lastUpdateCheck = 0;
let openCheck;
let offeredVersion;
let pendingInstall; // { updater, restart } once a Windows update is downloaded and chosen
let firstWindow = true;
let connection = {mode:'local'};
let connectionWindow;
let localStartup;
let firstRun=false; // nothing chosen yet: only the choice screen is open
let serviceOrigin=null;
let googleSignIn;
let documentEpoch=0,connectionSwitching=false;
const deviceAI=deviceAIOwner(()=>openDeviceAI({directory:app.getPath('userData')}));
const intentionalStops=new WeakSet();
const connectionOptions = {allowLocalTest:!app.isPackaged && process.env.SYLON_CONNECTION_TEST === '1'};
const appFile = name => pathToFileURL(join(app.getAppPath(),'desktop',name)).href;

protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);
app.setName(app.isPackaged ? 'Sylon Systems' : 'Sylon Systems Dev');
// Windows shows notifications under the installed Start menu shortcut's app ID (electron-builder.yml appId).
if (process.platform === 'win32') app.setAppUserModelId('com.sylonsystems.workspace');
const onlinePartition = origin => 'persist:' + onlinePartitionName(origin);

// Notifications (F3): in online mode the window closes to the tray (menu bar on Mac) and the main process keeps
// the workspace's event stream open (alerts.mjs), showing each notification natively. Quit from the tray.
let tray;
let quitting = false;
let alerts;
const shownNotes = new Set();
const recordTarget = row => {
  const page = ['leads', 'inbox', 'tasks', 'calendar'].includes(row?.page) ? row.page : '';
  return page ? '#' + page + (typeof row.recordId === 'string' && row.recordId ? '/' + encodeURIComponent(row.recordId) : '') : '';
};
function showMainWindow() {
  if (!ready || stopping) return;
  if (firstRun) return openConnectionSettings();
  if (!window || window.isDestroyed()) return openWindow();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
function openRecord(row) {
  const target = recordTarget(row);
  const existing = Boolean(window && !window.isDestroyed());
  showMainWindow();
  if (!target || !window) return;
  const contents = window.webContents;
  if (existing && !contents.isLoading()) contents.send('sylon:open-record', target);
  else contents.once('did-finish-load', () => { if (!contents.isDestroyed()) contents.send('sylon:open-record', target); });
}
function showAlert(row) {
  if (!row || typeof row.title !== 'string' || !Notification.isSupported()) return;
  // Someone looking at Sylon sees the alert centre; notify when the window is hidden, minimised or behind.
  if (row.type !== 'test' && window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused()) return;
  const note = new Notification({ title: row.title, body: typeof row.body === 'string' ? row.body : '', urgency: row.urgent ? 'critical' : 'normal' });
  shownNotes.add(note);
  const forget = () => shownNotes.delete(note);
  note.on('click', () => { forget(); openRecord(row); });
  note.on('close', forget);
  note.show();
}
function startAlerts() {
  if (connection.mode !== 'online' || !Notification.isSupported()) return;
  if (alerts) return;
  const origin = connection.origin;
  alerts = desktopAlerts({
    connect: ({ lastEventId, signal }) => session.fromPartition(onlinePartition(origin)).fetch(origin + '/api/events?client=desktop', {
      credentials: 'include', redirect: 'error', cache: 'no-store', signal,
      headers: { Accept: 'text/event-stream', ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}) } }),
    show: showAlert
  });
  alerts.start();
}
function stopAlerts() { alerts?.stop(); alerts = undefined; }
function ensureTray() {
  if (connection.mode !== 'online') { tray?.destroy(); tray = undefined; return; }
  if (tray) return;
  const size = process.platform === 'darwin' ? 18 : 16;
  const source = nativeImage.createFromPath(join(app.getAppPath(), 'public', 'assets', 'app-512.png'));
  const icon = nativeImage.createEmpty();
  for (const scale of [1, 2]) icon.addRepresentation({ scaleFactor: scale, buffer: source.resize({ width: size * scale, height: size * scale, quality: 'best' }).toPNG() });
  tray = new Tray(icon);
  tray.setToolTip('Sylon Systems');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Sylon', click: showMainWindow },
    { type: 'separator' },
    { label: 'Quit Sylon', click: () => { quitting = true; app.quit(); } }
  ]));
  if (process.platform !== 'darwin') tray.on('click', showMainWindow);
}
// The first time the window closes to the tray, say so once.
async function trayNotice() {
  const file = join(app.getPath('userData'), 'tray-notice');
  if (await access(file).then(() => true, () => false)) return;
  await writeFile(file, new Date().toISOString()).catch(() => {});
  if (!Notification.isSupported()) return;
  new Notification({ title: 'Sylon is still running', body: 'New leads, WhatsApp handoffs and reminders still reach you. To quit, use the Sylon icon in the ' + (process.platform === 'darwin' ? 'menu bar.' : 'system tray.') }).show();
}

function isWorkspace(url) {
  return url.protocol === scheme + ':' && url.host === 'workspace' && !url.username && !url.password;
}
function currentWorkspace(url) { return connection.mode==='online' ? url.origin===connection.origin && !url.username && !url.password : isWorkspace(url); }
function mainSender(event) { return event.sender===window?.webContents && (currentWorkspace(new URL(event.sender.getURL())) || event.sender.getURL()===appFile('offline.html')); }
function settingsSender(event) { return event.sender===connectionWindow?.webContents && event.sender.getURL()===appFile('connection.html'); }
let recordsMoving; // while a restore changes the records, the workspace server waits
function ensureLocalBackend() { return recordsMoving ? recordsMoving.then(ensureLocalBackend) : localStartup ??= startBackend(); }
// Stops the workspace server, lets `work` replace the records, and starts it again.
async function whileStopped(work) {
  if (connectionSwitching) throw new Error('The workspace connection is changing.');
  connectionSwitching = true;
  let release;
  recordsMoving = new Promise(resolve => { release = resolve; });
  try {
    await closeDeviceAI();
    await stopLocalForSwitch();
    closeSqlite();
    return await work();
  } finally {
    recordsMoving = undefined;
    connectionSwitching = false;
    release();
    void ensureLocalBackend().catch(showFailure);
  }
}
const justMe = () => !firstRun && connection.mode === 'local';
registerBackup({ app, dialog, ipcMain, shell, getWindow: () => window, whileStopped,
  allowed: event => justMe() && !connectionSwitching && mainSender(event) && event.senderFrame === event.sender.mainFrame });
function askBackup(what) {
  if (!justMe()) return;
  const existing = Boolean(window && !window.isDestroyed());
  showMainWindow();
  if (!window) return;
  const contents = window.webContents;
  if (existing && !contents.isLoading()) contents.send('sylon:backup-ask', what);
  else contents.once('did-finish-load', () => { if (!contents.isDestroyed()) contents.send('sylon:backup-ask', what); });
}
// The File menu offers backups only for Just me.
function showBackupMenu() {
  for (const id of ['backup', 'restore', 'backup-line']) {
    const item = Menu.getApplicationMenu()?.getMenuItemById(id);
    if (item) item.visible = justMe();
  }
}
function ensureDeviceAI(){return deviceAI.get();}
async function closeDeviceAI(){await deviceAI.close();}
async function stopLocalForSwitch(){
 if(!backend){localStartup=undefined;return;}
 const child=backend;intentionalStops.add(child);
 await new Promise((resolve,reject)=>{
  const message=data=>{if(data.switchRefused){clearTimeout(timeout);child.removeListener('exit',exited);child.removeListener('message',message);intentionalStops.delete(child);reject(new Error('Local work is still finishing. Let it finish before switching workspaces.'));}};
  const exited=()=>{clearTimeout(timeout);child.removeListener('message',message);localStartup=undefined;resolve();};
  const timeout=setTimeout(()=>{child.removeListener('message',message);child.removeListener('exit',exited);reject(new Error('Local work is still finishing. Try switching again shortly.'));},15000);
  child.on('message',message);child.once('exit',exited);child.postMessage('shutdown-for-switch');
 });
}
ipcMain.handle('sylon:local-ai',async(event,action,data)=>{
 if(connectionSwitching||connection.mode!=='online'||!window||!validAIFrame(event,window.webContents,connection.origin))throw new Error('Open your signed-in Sylon desktop workspace.');
 if(action==='cancel'){deviceAI?.cancel();return {cancelled:true};}
 const contents=event.sender,origin=connection.origin,epoch=documentEpoch;
 const capture=()=>{if(connectionSwitching||!window||window.webContents!==contents||contents.isDestroyed()||connection.mode!=='online'||connection.origin!==origin||documentEpoch!==epoch||!validAIFrame(event,contents,origin))throw new Error('Your desktop workspace changed.');return {origin,window:contents.id,epoch};};
 const request=async(path,{body,workspaceId,signal}={})=>{
  capture();if(!['/api/session','/api/assistant/local-context','/api/assistant/local-context/validate'].includes(path))throw new Error('Unsupported workspace request.');
  return contents.session.fetch(origin+path,{method:body?'POST':'GET',credentials:'include',redirect:'error',headers:{Accept:'application/json',...(body?{'Content-Type':'application/json',Origin:origin}:{}),...(workspaceId?{'X-Sylon-Workspace':workspaceId}:{})},body:body?JSON.stringify(body):undefined,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000)});
 };
 try{return await (await ensureDeviceAI()).invoke(action,data,{capture,request});}catch(error){return {error:{status:error.status??409,message:error.message||'The local AI request could not finish.'}};}
});

function openConnectionSettings() {
  if(connectionWindow && !connectionWindow.isDestroyed()){connectionWindow.show();return connectionWindow.focus();}
  connectionWindow=new BrowserWindow({parent:window,modal:Boolean(window),width:620,height:firstRun?440:600,minWidth:420,minHeight:firstRun?400:520,resizable:true,show:false,title:firstRun?'Sylon Systems':'Workspace connection · Sylon Systems',autoHideMenuBar:true,
    backgroundColor:nativeTheme.shouldUseDarkColors?'#000000':'#f7f7f7',icon:join(app.getAppPath(),'public','assets','app-512.png'),
    webPreferences:{preload:join(app.getAppPath(),'desktop/connection-preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
  connectionWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  connectionWindow.webContents.on('will-navigate',event=>event.preventDefault());
  connectionWindow.once('ready-to-show',()=>{connectionWindow?.show();closeStartupWindow();});
  connectionWindow.on('closed',()=>{connectionWindow=undefined;});
  void connectionWindow.loadFile(join(app.getAppPath(),'desktop/connection.html'));
}
function closeStartupWindow(){
  if(startupWindow){const previous=startupWindow;startupWindow=undefined;previous.destroy();}
  ipcMain.removeHandler('sylon:startup-status');
}
// Window controls float over the app (no title strip). Match their background to the theme.
ipcMain.handle('sylon:title-bar',(event,light)=>{
  if(!mainSender(event)||process.platform==='darwin'||!window||window.isDestroyed())return;
  window.setTitleBarOverlay({color:light===true?'#f7f7f7':'#000000',symbolColor:light===true?'#1c1b22':'#f4f2fa',height:42});
});
ipcMain.handle('sylon:app-version',event=>mainSender(event)?app.getVersion():null);
ipcMain.handle('sylon:alerts-refresh',event=>{if(mainSender(event))alerts?.refresh({force:true});});
ipcMain.handle('sylon:connection-open',event=>{if(!mainSender(event))return;openConnectionSettings();});
ipcMain.handle('sylon:connection-retry',event=>{if(!mainSender(event)||connection.mode!=='online')return;void window.loadURL(connection.origin+'/').catch(showOffline);});
ipcMain.handle('sylon:google-cancel',event=>{if(mainSender(event))googleSignIn?.abort();});
ipcMain.handle('sylon:google-sign-in',async(event,data)=>{
 if(!mainSender(event)||connection.mode!=='online')return {error:'Open your online Sylon workspace first.'};
 if(googleSignIn)return {error:'Google sign-in is already waiting in your browser.'};
 const origin=connection.origin;const contents=event.sender;const controller=new AbortController();googleSignIn=controller;
 try{return await googleDesktopSignIn({origin,inviteToken:data?.inviteToken,signal:controller.signal,openBrowser:url=>shell.openExternal(url),
  saveSession:async({value,seconds})=>{
   if(contents.isDestroyed()||window?.webContents!==contents||connection.origin!==origin)throw new Error('The workspace changed before sign-in completed.');
   await contents.session.cookies.set({url:origin,name:'sylon_session',value,path:'/',httpOnly:true,secure:new URL(origin).protocol==='https:',sameSite:'strict',expirationDate:Date.now()/1000+seconds});
  }});}catch(error){return {error:controller.signal.aborted?'Google sign-in cancelled.':error.message};}finally{if(googleSignIn===controller)googleSignIn=undefined;}
});
ipcMain.handle('sylon:connection-get',event=>{if(!settingsSender(event))return;return {...connection,firstRun,service:Boolean(serviceOrigin),usingService:connection.mode==='online'&&connection.origin===serviceOrigin};});
ipcMain.handle('sylon:connection-test',async(event,value)=>{if(!settingsSender(event))return;try{return await checkServer(value,connectionOptions);}catch(error){return {error:error.message};}});
ipcMain.handle('sylon:connection-save',async(event,value)=>{
  if(!settingsSender(event))return;
  if(connectionSwitching)return {error:'The workspace connection is already changing.'};
  connectionSwitching=true;
  try {
    const data=chosenConnection(value,serviceOrigin);
    // Choosing what is already in use changes nothing.
    if(!firstRun&&data?.mode===connection.mode&&(data.mode==='local'||data.origin===connection.origin)){connectionWindow?.close();return {saved:true};}
    // The build's own service needs no check; if it cannot be reached the offline screen offers a retry.
    if(value?.mode==='online')await checkServer(data.origin,connectionOptions);
    googleSignIn?.abort();
    await closeDeviceAI();
    if(data?.mode==='online')await stopLocalForSwitch();
    connection=await saveConnection(app.getPath('userData'),data,connectionOptions);
    firstWindow=true;
    stopAlerts();
    const choiceScreen=connectionWindow;
    const chosenFirst=firstRun;
    firstRun=false;
    showBackupMenu();
    // Open the next window before closing the last one, or Windows treats the app as closed.
    if(!chosenFirst){choiceScreen?.close();window?.destroy();}
    if(connection.mode==='local')void ensureLocalBackend().catch(showFailure);
    ensureTray();
    openWindow();
    if(chosenFirst)choiceScreen?.close();
    startAlerts();
    return {saved:true};
  }catch(error){return {error:error.message};}finally{connectionSwitching=false;}
});
function showOffline(){if(window&&!window.isDestroyed())void window.loadFile(join(app.getAppPath(),'desktop/offline.html'));}

function startBackend() {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(join(app.getAppPath(), 'src', 'server.mjs'), [], {
      serviceName: 'Sylon Workspace',
      env: { ...backendOperatingEnvironment(), PORT: '0', SYLON_MODE: 'desktop', SYLON_DESKTOP_KEY: desktopKey,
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
      localStartup=undefined;
      if (!stopping&&!intentionalStops.has(child)) {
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
      const origin = await (typeof startup==='function'?startup():startup);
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
  // mailto: and tel: open the person's own email and phone apps.
  if (mayOpenExternally(url)) {
    void shell.openExternal(url.href).catch(() => {});
  }
}

function openWindow() {
  const mac = process.platform === 'darwin';
  const browserSession = session.fromPartition(connection.mode==='online'?onlinePartition(connection.origin):'persist:sylon-workspace');
  browserSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  browserSession.setPermissionCheckHandler(()=>false);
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
  window.on('close', event => {
    if (quitting || stopping || connection.mode !== 'online' || !tray) return;
    event.preventDefault();
    window.hide();
    void trayNotice();
  });
  window.on('query-session-end', () => { quitting = true; });
  window.once('ready-to-show', () => {
    if (!window) return;
    window.show();
    window.webContents.send('sylon-window-shown');
    closeStartupWindow();
  });
  window.on('closed', () => { googleSignIn?.abort();deviceAI?.cancel(); window = undefined; });
  window.webContents.on('did-finish-load', () => { void updateAfterLoad(); alerts?.refresh(); });
  window.webContents.on('did-start-loading',()=>{documentEpoch++;deviceAI?.cancel();});
  window.webContents.on('render-process-gone',()=>deviceAI?.cancel());
  window.webContents.on('will-navigate', (event, destination) => {
    const url = new URL(destination);
    if (currentWorkspace(url)) return;
    event.preventDefault();
    openExternal(url);
  });
  window.webContents.on('will-redirect',(event,destination)=>{if(!currentWorkspace(new URL(destination)))event.preventDefault();});
  window.webContents.setWindowOpenHandler(({ url: destination }) => {
    const url = new URL(destination);
    if (currentWorkspace(url)) void window.loadURL(url.href).catch(connection.mode==='online'?showOffline:showFailure);
    else openExternal(url);
    return { action: 'deny' };
  });
  const target=connection.mode==='online'?connection.origin+'/':address;
  const initialAddress = firstWindow ? target + '?launch' : target;
  firstWindow = false;
  void window.loadURL(initialAddress).catch(connection.mode==='online'?showOffline:showFailure);
}

function showFailure() {
  if (stopping) return;
  stopping = true;
  dialog.showErrorBox('Couldn’t open Sylon Systems', 'Your workspace files are still on this computer. Close and reopen the app to try again.');
  app.quit();
}

async function releaseInfo() {
  return releaseMetadata ??= JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8')).sylonUpdates;
}
async function loadUpdater() {
  const release = await releaseInfo();
  const yaml = await import('js-yaml');
  const installedConfig = yaml.load(await readFile(join(process.resourcesPath, 'app-update.yml'), 'utf8'));
  assertUpdateConfig(installedConfig, release, process.platform);
  const imported = await import('electron-updater');
  return imported.autoUpdater ?? imported.default.autoUpdater;
}
async function fetchLatest() {
  const release = await releaseInfo();
  const response = await net.fetch(updateFeed(release.feedURL) + 'sylon-latest.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('The release manifest is unavailable.');
  return response.json();
}
async function offerMacDownload(status) {
  if (!window || window.isDestroyed() || !status.downloadURL || offeredVersion === status.nextVersion) return;
  offeredVersion = status.nextVersion;
  const { response } = await dialog.showMessageBox(window, {
    type: 'info', buttons: ['Download update', 'Later'], defaultId: 0, cancelId: 1,
    message: 'Sylon ' + status.nextVersion + ' is available',
    detail: 'You have Sylon ' + app.getVersion() + '. Download the new version, open it and drag Sylon Systems into Applications to replace this one. Your workspace stays as it is.'
  });
  if (response === 0) await shell.openExternal(status.downloadURL);
}
async function offerWindowsRestart(status) {
  if (pendingInstall || !window || window.isDestroyed()) return;
  const { response } = await dialog.showMessageBox(window, {
    type: 'info', buttons: ['Restart now', 'When I close Sylon'], defaultId: 0, cancelId: 1,
    message: 'Sylon ' + status.nextVersion + ' is ready to install',
    detail: 'Restart now to finish, or it installs when you close Sylon. Your workspace is saved first and stays as it is.'
  });
  pendingInstall = { updater: status.updater, restart: response === 0 };
  if (response === 0) app.quit();
}
// Each launch already checked before the workspace opened. A refresh checks
// again in the background without interrupting work.
async function updateAfterLoad() {
  if (!window || window.isDestroyed() || stopping) return;
  if (updateStatus.state === 'available') return offerMacDownload(updateStatus);
  if (openCheck || pendingInstall || Date.now() - lastUpdateCheck < 30_000) return;
  lastUpdateCheck = Date.now();
  openCheck = (async () => {
    const result = await checkWhileOpen({ packaged: app.isPackaged, platform: process.platform, currentVersion: app.getVersion(),
      release: await releaseInfo(), loadUpdater, fetchLatest });
    if (result.state === 'available') await offerMacDownload(result);
    if (result.state === 'ready') await offerWindowsRestart(result);
  })().catch(() => {}).finally(() => { openCheck = undefined; });
  return openCheck;
}

function showUpdateStatus(status) {
  updateStatus = status;
  if (startupWindow && !startupWindow.isDestroyed()) startupWindow.webContents.send('sylon:startup-status', status);
}

async function checkStartupUpdate() {
  const release = await releaseInfo();
  lastUpdateCheck = Date.now();
  if (app.isPackaged && release?.enabled === true && ['darwin', 'win32'].includes(process.platform)) {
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
    release, onStatus: showUpdateStatus, loadUpdater, fetchLatest,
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
    if (ready && firstRun) return openConnectionSettings();
    if (window?.isMinimized()) window.restore();
    if (window) { window.show(); window.focus(); }
    else if (startupWindow) { startupWindow.show(); startupWindow.focus(); }
    else if (ready) openWindow();
  });
  app.whenReady().then(async () => {
    await checkStartupUpdate();
    if (stopping) return;
    // Before anything looks at the records: finish or forget a restore that was cut off.
    await recoverRestore(app.getPath('userData'));
    serviceOrigin=await serviceOriginOf(app.getAppPath(),connectionOptions);
    const launch=await launchChoice(app.getPath('userData'),serviceOrigin);
    try { connection=await readConnection(app.getPath('userData'),connectionOptions); } catch { connection={mode:'local'}; }
    if(launch==='service')connection={mode:'online',origin:serviceOrigin};
    firstRun=launch==='choose';
    if(!firstRun&&connection.mode==='local')void ensureLocalBackend().catch(showFailure);
    const browserSession = session.fromPartition('persist:sylon-workspace');
    browserSession.protocol.handle(scheme, workspaceProtocol(ensureLocalBackend));
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    browserSession.setPermissionCheckHandler(() => false);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      {label:'File',submenu:[{id:'backup',label:'Back up my records…',click:()=>askBackup('backup')},{id:'restore',label:'Restore from a backup…',click:()=>askBackup('restore')},{id:'backup-line',type:'separator'},{label:'Workspace connection…',click:openConnectionSettings},{type:'separator'},{role:'close'}]}, { role: 'editMenu' },
      { label: 'View', submenu: [
        { role: 'reload' }, { type: 'separator' },
        { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }
      ] },
      { role: 'windowMenu' }
    ]));
    showBackupMenu();
    ready = true;
    ensureTray();
    if (firstRun) openConnectionSettings(); else openWindow();
    startAlerts();
    powerMonitor.on('resume', () => alerts?.refresh({ force: true }));
    powerMonitor.on('unlock-screen', () => alerts?.refresh());
    powerMonitor.on('shutdown', () => { quitting = true; app.quit(); });
  }).catch(showFailure);
  app.on('activate', () => { if (!ready) return; if (firstRun) openConnectionSettings(); else if (!window) openWindow(); else showMainWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', event => {
    quitting = true;
    stopAlerts();
    if (!backend && pendingInstall) {
      // The workspace has saved and stopped. Start the downloaded installer
      // (silently, then reopen Sylon if the person chose Restart now).
      const { updater, restart } = pendingInstall;
      pendingInstall = undefined;
      stopping = true;
      event.preventDefault();
      try { updater.install(true, restart); } catch {}
      setImmediate(() => app.quit());
      return;
    }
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
