const { contextBridge, ipcRenderer } = require('electron');

const shown = new Promise(resolve => ipcRenderer.once('sylon-window-shown', () => resolve()));
contextBridge.exposeInMainWorld('sylonLaunch', { whenShown: () => shown });
contextBridge.exposeInMainWorld('sylonDesktop', {openConnection:()=>ipcRenderer.invoke('sylon:connection-open'),retry:()=>ipcRenderer.invoke('sylon:connection-retry')});
