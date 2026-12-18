const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('autoOauth', {
  report(type, payload) {
    ipcRenderer.send('auth:event', { type, payload });
  },
});
