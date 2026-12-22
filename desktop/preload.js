const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('ortakBridge', { call: (cmd, args) => ipcRenderer.invoke('ortak', cmd, args) });
}
