const { contextBridge, ipcRenderer } = require('electron');

const shown = new Promise(resolve => ipcRenderer.once('sylon-window-shown', () => resolve()));
contextBridge.exposeInMainWorld('sylonLaunch', { whenShown: () => shown });
contextBridge.exposeInMainWorld('sylonDesktop', {version:()=>ipcRenderer.invoke('sylon:app-version'),titleBar:light=>ipcRenderer.invoke('sylon:title-bar',Boolean(light)),openConnection:()=>ipcRenderer.invoke('sylon:connection-open'),retry:()=>ipcRenderer.invoke('sylon:connection-retry'),signInGoogle:data=>ipcRenderer.invoke('sylon:google-sign-in',{inviteToken:data?.inviteToken}),cancelGoogle:()=>ipcRenderer.invoke('sylon:google-cancel')});
contextBridge.exposeInMainWorld('sylonLocalAI',{
 inspect:data=>ipcRenderer.invoke('sylon:local-ai','inspect',data),
 configure:data=>ipcRenderer.invoke('sylon:local-ai','configure',data),
 answer:data=>ipcRenderer.invoke('sylon:local-ai','answer',data),
 usage:()=>ipcRenderer.invoke('sylon:local-ai','usage'),
 cancel:()=>ipcRenderer.invoke('sylon:local-ai','cancel')
});
