const { contextBridge, ipcRenderer } = require('electron');

const shown = new Promise(resolve => ipcRenderer.once('sylon-window-shown', () => resolve()));
contextBridge.exposeInMainWorld('sylonLaunch', { whenShown: () => shown });
