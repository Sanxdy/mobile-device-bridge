// Preload — the ONLY surface the renderer gets. contextIsolation is on and
// nodeIntegration is off, so the page never sees fs / child_process / ipcRenderer.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const desktopApp = {
  platform: process.platform, // 'darwin' | 'win32' | 'linux'
  isElectron: true,

  // Window controls
  minimize: () => ipcRenderer.send('window-minimize'),
  maximize: () => ipcRenderer.send('window-maximize'),
  close: () => ipcRenderer.send('window-close'),
  appVersion: () => ipcRenderer.invoke('app-version'),

  // Native dialogs. The renderer supplies filters/properties, so one handler
  // serves Save log, Save screenshot, Install .apk/.ipa and Push.
  showSaveDialog: (options) => ipcRenderer.invoke('show-save-dialog', options),
  showOpenDialog: (options) => ipcRenderer.invoke('show-open-dialog', options),

  // Folder picker for "Pull all in this folder" -> { canceled, folderPath }
  showFolderDialog: (options) => ipcRenderer.invoke('show-folder-dialog', options),

  // Copy a pulled (staged) file to the destination the user picked.
  copyStagedFile: (sourcePath, destinationPath) =>
    ipcRenderer.invoke('copy-staged-file', { sourcePath, destinationPath }),
  saveStagedFile: (sourcePath, destinationPath) =>
    ipcRenderer.invoke('save-staged-file', { sourcePath, destinationPath }),

  // Open an http(s) link in the OS browser; reveal a file in Finder/Explorer.
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  revealInFolder: (targetPath) => ipcRenderer.invoke('reveal-in-folder', targetPath),

  // Drag-and-drop: Electron 44 removed File.path, so a renderer cannot read a
  // dropped file's location any other way. Returns '' when unavailable.
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch (e) {
      return '';
    }
  },
};

contextBridge.exposeInMainWorld('desktopApp', desktopApp);
