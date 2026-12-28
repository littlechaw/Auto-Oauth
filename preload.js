const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  saveAccount: (account) => ipcRenderer.invoke('accounts:save', account),
  deleteAccount: (id) => ipcRenderer.invoke('accounts:delete', id),
  startAuthorization: (id) => ipcRenderer.invoke('auth:start', id),
  setCpaPriority: (id) => ipcRenderer.invoke('cpa:set-priority', id),
  cancelAuthorization: () => ipcRenderer.invoke('auth:cancel'),
  submitCode: (code) => ipcRenderer.invoke('auth:submit-code', code),
  getSmsState: () => ipcRenderer.invoke('sms:state'),
  smsBalance: (provider) => ipcRenderer.invoke('sms:balance', provider),
  acquireSms: (provider, country) => ipcRenderer.invoke('sms:acquire', provider, country),
  finishSms: (action) => ipcRenderer.invoke('sms:finish', action),
  retrySms: () => ipcRenderer.invoke('sms:retry'),
  onStatus(callback) {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('auth:status', listener);
    return () => ipcRenderer.removeListener('auth:status', listener);
  },
  onAccounts(callback) {
    const listener = (_event, accounts) => callback(accounts);
    ipcRenderer.on('accounts:changed', listener);
    return () => ipcRenderer.removeListener('accounts:changed', listener);
  },
  onSms(callback) {
    const listener = (_event, session) => callback(session);
    ipcRenderer.on('sms:changed', listener);
    return () => ipcRenderer.removeListener('sms:changed', listener);
  },
});
