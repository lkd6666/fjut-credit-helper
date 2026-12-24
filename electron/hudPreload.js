const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hudAPI', {
  cancelQuery: () => ipcRenderer.invoke('query:cancel'),
  focusBrowser: () => ipcRenderer.invoke('browser:focus'),
  showMainWindow: () => ipcRenderer.invoke('main:show'),
  resizeHud: (size) => ipcRenderer.invoke('hud:resize', size),
  resolveIntervention: (action) => ipcRenderer.invoke('intervention:resolve', action),
  onUpdate: (cb) => {
    const l = (_, d) => cb(d);
    ipcRenderer.on('hud:update', l);
    return () => ipcRenderer.removeListener('hud:update', l);
  },
  onTheme: (cb) => {
    const l = (_, t) => cb(t);
    ipcRenderer.on('hud:theme', l);
    return () => ipcRenderer.removeListener('hud:theme', l);
  }
});
