const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('sylonConnection',{
  get:()=>ipcRenderer.invoke('sylon:connection-get'),
  test:origin=>ipcRenderer.invoke('sylon:connection-test',origin),
  save:data=>ipcRenderer.invoke('sylon:connection-save',data)
});
