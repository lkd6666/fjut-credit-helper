const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('fjutAPI', {
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  loadConfig: () => ipcRenderer.invoke('config:load'),
  saveConfig: (config) => ipcRenderer.invoke('config:save', config),
  getCourseCatalog: () => ipcRenderer.invoke('courses:catalog'),
  exportDiagnostics: (payload) => ipcRenderer.invoke('diagnostics:export', payload),

  pickAndParseCatalog: () => ipcRenderer.invoke('catalog:pick-and-parse'),
  parseCatalogPath: (filePath, customMapping, headerRowOverride = null) =>
    ipcRenderer.invoke('catalog:parse-path', { filePath, customMapping, headerRowOverride }),
  saveCustomCatalog: (payload) => ipcRenderer.invoke('catalog:save-custom', payload),
  resetDefaultCatalog: () => ipcRenderer.invoke('catalog:reset-default'),
  getPathForFile: (file) => webUtils.getPathForFile(file),

  startQuery: (params) => ipcRenderer.invoke('query:start', params),
  cancelQuery: () => ipcRenderer.invoke('query:cancel'),
  clearSession: () => ipcRenderer.invoke('query:clear-session'),

  openBrowser: () => ipcRenderer.invoke('browser:open'),
  focusBrowser: () => ipcRenderer.invoke('browser:focus'),
  resolveIntervention: (action) => ipcRenderer.invoke('intervention:resolve', action),

  onLog: (cb) => {
    const l = (_, d) => cb(d);
    ipcRenderer.on('crawler:log', l);
    return () => ipcRenderer.removeListener('crawler:log', l);
  },
  onProgress: (cb) => {
    const l = (_, d) => cb(d);
    ipcRenderer.on('crawler:progress', l);
    return () => ipcRenderer.removeListener('crawler:progress', l);
  },
  onIntervention: (cb) => {
    const l = (_, d) => cb(d);
    ipcRenderer.on('crawler:intervention', l);
    return () => ipcRenderer.removeListener('crawler:intervention', l);
  },
  onInterventionCleared: (cb) => {
    const l = (_, d) => cb(d);
    ipcRenderer.on('crawler:intervention-cleared', l);
    return () => ipcRenderer.removeListener('crawler:intervention-cleared', l);
  },
  onResult: (cb) => {
    const l = (_, d) => cb(d);
    ipcRenderer.on('crawler:result', l);
    return () => ipcRenderer.removeListener('crawler:result', l);
  }
});
