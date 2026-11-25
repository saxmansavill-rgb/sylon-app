const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sylonStartup', Object.freeze({
  observe(callback) {
    const receive = (_event, value) => callback(value);
    ipcRenderer.on('sylon:startup-status', receive);
    ipcRenderer.invoke('sylon:startup-status').then(callback).catch(() => {});
  }
}));
