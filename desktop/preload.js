const { contextBridge, ipcRenderer, webFrame } = require('electron');

function getArg(prefix) {
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : '';
}

const port = getArg('--jetlite-port=');
const token = getArg('--jetlite-token=');

ipcRenderer.on('jetlite:trim-renderer', () => {
  try {
    webFrame.clearCache();
    if (typeof window.gc === 'function') {
      window.gc();
      window.gc();
    }
  } catch {}
});

contextBridge.exposeInMainWorld('jetlite', {
  apiBase: port ? `http://127.0.0.1:${port}` : '',
  token,
  platform: process.platform,
  openFolderDialog: () => ipcRenderer.invoke('dialog:openFolder'),
  openFileDialog: (filters) => ipcRenderer.invoke('dialog:openFile', filters),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  openAuthWindow: (url, title) => ipcRenderer.invoke('ai:openAuthWindow', { url, title }),
  openPersistentWebSession: (url, title) => ipcRenderer.invoke('ai:openPersistentWebSession', { url, title }),
  injectToPersistentWebSession: (url, text, autoSend = false) =>
    ipcRenderer.invoke('ai:injectToPersistentWebSession', { url, text, autoSend }),
  getMemoryInfo: () => ipcRenderer.invoke('metrics:memory'),
  trimMemory: () => ipcRenderer.invoke('metrics:trim'),
  resolveProxy: (url) => ipcRenderer.invoke('net:resolveProxy', url || ''),
  quitForUpdate: (opts) => ipcRenderer.invoke('update:quitAndInstall', opts || {}),
  setNativeTheme: (opts) => ipcRenderer.invoke('theme:set', opts),
  windowControl: (action) => ipcRenderer.invoke('window:control', action),
  reloadWindow: () => ipcRenderer.invoke('app:reloadWindow'),
  verifyHealth: () => ipcRenderer.invoke('app:verifyHealth'),
  onMenuAction: (cb) => {
    const handler = (_evt, action) => cb(action);
    ipcRenderer.on('jetlite:menu-action', handler);
    return () => ipcRenderer.removeListener('jetlite:menu-action', handler);
  },
  onOpenPath: (cb) => {
    const handler = (_evt, targetPath) => cb(targetPath);
    ipcRenderer.on('jetlite:open-path', handler);
    return () => ipcRenderer.removeListener('jetlite:open-path', handler);
  },
  onTriggerUpdateCheck: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('jetlite:check-updates', handler);
    return () => ipcRenderer.removeListener('jetlite:check-updates', handler);
  },
});
