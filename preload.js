const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  getInstalledVersions: () => ipcRenderer.invoke('get-installed-versions'),
  getLatestVersions:    () => ipcRenderer.invoke('get-latest-versions'),
  installTool:          (toolId, customId) => ipcRenderer.send('install-tool', toolId, customId),
  onInstallOutput:      (cb) => ipcRenderer.on('install-output', (_e, toolId, data) => cb(toolId, data)),
  onInstallDone:        (cb) => ipcRenderer.on('install-done',   (_e, toolId, ok)   => cb(toolId, ok)),
  wingetSearch:         (query) => ipcRenderer.invoke('winget-search', query),
  getSettings:          () => ipcRenderer.invoke('get-settings'),
  saveSettings:         (s) => ipcRenderer.invoke('save-settings', s),
  notifyUpdates:        (count) => ipcRenderer.send('notify-updates', count),
  onTriggerAutoUpdate:  (cb) => ipcRenderer.on('trigger-auto-update', cb),
  windowMinimize:       () => ipcRenderer.send('window-minimize'),
  windowMaximize:       () => ipcRenderer.send('window-maximize'),
  windowClose:          () => ipcRenderer.send('window-close'),
});