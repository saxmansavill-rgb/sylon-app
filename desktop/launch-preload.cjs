const { contextBridge, ipcRenderer } = require('electron');

const shown = new Promise(resolve => ipcRenderer.once('sylon-window-shown', () => resolve()));
contextBridge.exposeInMainWorld('sylonLaunch', { whenShown: () => shown });
contextBridge.exposeInMainWorld('sylonDesktop', {version:()=>ipcRenderer.invoke('sylon:app-version'),titleBar:light=>ipcRenderer.invoke('sylon:title-bar',Boolean(light)),openConnection:()=>ipcRenderer.invoke('sylon:connection-open'),retry:()=>ipcRenderer.invoke('sylon:connection-retry'),signInGoogle:data=>ipcRenderer.invoke('sylon:google-sign-in',{inviteToken:data?.inviteToken}),cancelGoogle:()=>ipcRenderer.invoke('sylon:google-cancel'),notifications:true,alertsChanged:()=>ipcRenderer.invoke('sylon:alerts-refresh')});
// A clicked notification opens its record (main.mjs sends only these page links).
ipcRenderer.on('sylon:open-record',(_event,target)=>{if(typeof target==='string'&&/^#(leads|inbox|tasks|calendar)(\/[\w%.-]{1,200})?$/.test(target))location.hash=target;});
contextBridge.exposeInMainWorld('sylonLocalAI',{
 inspect:data=>ipcRenderer.invoke('sylon:local-ai','inspect',data),
 configure:data=>ipcRenderer.invoke('sylon:local-ai','configure',data),
 answer:data=>ipcRenderer.invoke('sylon:local-ai','answer',data),
 usage:()=>ipcRenderer.invoke('sylon:local-ai','usage'),
 cancel:()=>ipcRenderer.invoke('sylon:local-ai','cancel')
});
