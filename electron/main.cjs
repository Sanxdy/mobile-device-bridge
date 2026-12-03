// Electron main process — Mobile Device Bridge (unity-device-viewer, macOS + Windows).
//
// The window is served by a detached Node child (server.js) on port 7800. A child
// server outlives the window, so launch must verify that whatever holds the port
// is THIS app at THIS version and evict anything stale or foreign.
//
// COEXISTENCE: the released Android app (adb-unity-logcat-viewer 1.5.0) also
// listens on 7800. Opening this app while 1.5.0 runs evicts 1.5.0's server and
// its window loses its backend. 2.0.0 is the replacement, not a companion.
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn, exec } = require('child_process');

const SERVER_PORT = 7800;

let mainWindow = null;
let serverProcess = null;
let quitting = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Port / server lifecycle
// ---------------------------------------------------------------------------

// Last-resort check: does ANYTHING answer 200 on /api/health?
function checkServerRunning(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => { req.destroy(); resolve(false); });
  });
}

// Identifies the port holder:
//   { present: true,  current: true }   — our current build
//   { present: true,  current: false }  — stale (old version) or foreign process
//   { present: false, current: false }  — nothing listening
function checkServerVersion(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        let version = '';
        let ok = false;
        try {
          const parsed = JSON.parse(body);
          version = String(parsed.version || '');
          ok = parsed.ok !== false;
        } catch (_) { /* non-JSON holder: treat as foreign */ }
        resolve({ present: true, current: ok && version === app.getVersion(), version });
      });
    });
    req.on('error', () => resolve({ present: false, current: false, version: '' }));
    req.setTimeout(1200, () => { req.destroy(); resolve({ present: false, current: false, version: '' }); });
  });
}

// Kills whatever listens on the port: lsof on POSIX, netstat+taskkill on Windows.
function killPortHolders(port) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      exec(`netstat -ano | findstr :${port}`, (err, stdout) => {
        const pids = new Set();
        for (const line of String(stdout || '').split('\n')) {
          const parts = line.trim().split(/\s+/);
          if (parts.length >= 5 && parts[3] === 'LISTENING') pids.add(parts[4]);
        }
        if (!pids.size) return resolve();
        exec(`taskkill /F ${[...pids].map((p) => `/PID ${p}`).join(' ')}`, () => resolve());
      });
    } else {
      // -sTCP:LISTEN matters: plain `lsof -ti tcp:7800` also matches every CLIENT
      // with a socket to that port, so eviction would SIGTERM unrelated processes
      // (including our own renderer's connections in tests).
      exec(`lsof -ti tcp:${port} -sTCP:LISTEN`, (err, stdout) => {
        const pids = String(stdout || '').split('\n').map((s) => parseInt(s, 10)).filter(Boolean);
        if (!pids.length) return resolve();
        for (const pid of pids) {
          try { process.kill(pid, 'SIGTERM'); } catch (_) { /* already gone */ }
        }
        setTimeout(resolve, 300);
      });
    }
  });
}

function postJsonQuiet(port, urlPath, payload = {}, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => { res.resume(); res.on('end', resolve); }
    );
    req.on('error', () => resolve());
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve(); });
    req.write(body);
    req.end();
  });
}

function startLocalServer() {
  const serverScript = path.join(__dirname, '..', 'server.js');
  // In a packaged Windows build process.execPath is the Electron .exe itself.
  // Spawning it WITHOUT ELECTRON_RUN_AS_NODE=1 opens a second app window, which
  // spawns again — the infinite window loop fixed in the Android app's 1.1.2.
  const env = Object.assign({}, process.env, {
    PORT: String(SERVER_PORT),
    ELECTRON_RUN_AS_NODE: '1',
  });
  try {
    serverProcess = spawn(process.execPath, [serverScript], { env, stdio: 'ignore' });
    serverProcess.on('error', () => { serverProcess = null; });
    serverProcess.unref();
  } catch (_) {
    serverProcess = null;
  }
}

// Makes the server on SERVER_PORT be OUR build with an empty log ring.
async function ensureCurrentServer() {
  // Clear whatever is listening first, so a relaunch never replays yesterday's
  // log backlog (the leftover-log saga from the Android app).
  await postJsonQuiet(SERVER_PORT, '/api/logs/clear', {}, 3000);

  for (let attempt = 0; attempt < 2; attempt++) {
    const state = await checkServerVersion(SERVER_PORT);
    if (state.current) return true;

    if (state.present) {
      await killPortHolders(SERVER_PORT);
      await sleep(350);
    }

    startLocalServer();

    // Spec §5: wait up to ~4 s for the current version.
    for (let i = 0; i < 20; i++) {
      await sleep(200);
      const after = await checkServerVersion(SERVER_PORT);
      if (after.current) {
        await postJsonQuiet(SERVER_PORT, '/api/logs/clear', {}, 2000);
        return true;
      }
    }
  }
  // Last resort: something answers on the port.
  return checkServerRunning(SERVER_PORT);
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function resolveIcon() {
  const iconIco = path.join(__dirname, '..', 'build', 'icon.ico');
  const iconPng = path.join(__dirname, '..', 'build', 'icon.png');
  if (process.platform === 'win32' && fs.existsSync(iconIco)) return iconIco;
  return fs.existsSync(iconPng) ? iconPng : undefined;
}

async function createWindow() {
  await ensureCurrentServer();

  const isMac = process.platform === 'darwin';
  const iconPath = resolveIcon();
  const iconPng = path.join(__dirname, '..', 'build', 'icon.png');

  if (isMac && app.dock && fs.existsSync(iconPng)) {
    try { app.dock.setIcon(iconPng); } catch (_) { /* no dock */ }
  }

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0a1018',
    title: 'Mobile Device Bridge',
    icon: iconPath,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 16, y: 14 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload needs require('electron') for the contextBridge + webUtils.
      sandbox: false,
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${SERVER_PORT}`);

  mainWindow.on('closed', () => { mainWindow = null; });
}

// ---------------------------------------------------------------------------
// Single instance — a second launch focuses the existing window instead of
// racing a second server onto the same port.
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(createWindow);
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

ipcMain.on('window-minimize', () => { if (mainWindow) mainWindow.minimize(); });

ipcMain.on('window-maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});

ipcMain.on('window-close', () => { if (mainWindow) mainWindow.close(); });

ipcMain.handle('app-version', () => app.getVersion());

ipcMain.handle('show-save-dialog', async (event, options) => {
  if (!mainWindow) return { canceled: true };
  try {
    return await dialog.showSaveDialog(mainWindow, Object.assign({}, options || {}));
  } catch (err) {
    return { canceled: true, error: String(err.message || err) };
  }
});

// One handler serves Install (.apk/.ipa/.app) and Push (multi-select); the
// renderer supplies filters/properties so both presets share it.
ipcMain.handle('show-open-dialog', async (event, options) => {
  if (!mainWindow) return { canceled: true, filePaths: [] };
  try {
    return await dialog.showOpenDialog(mainWindow, Object.assign({}, options || {}));
  } catch (err) {
    return { canceled: true, filePaths: [], error: String(err.message || err) };
  }
});

// Folder picker for "Pull all in this folder". Deliberately separate from the
// file picker so a directory can never be mistaken for a file.
ipcMain.handle('show-folder-dialog', async (event, options) => {
  if (!mainWindow) return { canceled: true, folderPath: null };
  const opts = Object.assign({ title: 'Choose a destination folder' }, options || {});
  opts.properties = ['openDirectory', 'createDirectory'];
  if (!Array.isArray(opts.filters)) delete opts.filters;
  try {
    const result = await dialog.showOpenDialog(mainWindow, opts);
    if (!result || result.canceled || !result.filePaths || !result.filePaths.length) {
      return { canceled: true, folderPath: null };
    }
    return { canceled: false, folderPath: result.filePaths[0] };
  } catch (err) {
    return { canceled: true, folderPath: null, error: String(err.message || err) };
  }
});

// Copies a staged (pulled) file to the user's chosen destination.
async function copyStaged(sourcePath, destinationPath) {
  try {
    if (!sourcePath || !destinationPath) {
      return { ok: false, error: 'Source and destination paths are required.' };
    }
    await fs.promises.access(sourcePath, fs.constants.R_OK);
    await fs.promises.copyFile(sourcePath, destinationPath);
    const stat = await fs.promises.stat(destinationPath);
    return { ok: true, path: destinationPath, size: stat.size };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

// Accepts both an options object and two positional strings.
ipcMain.handle('copy-staged-file', async (event, arg1, arg2) => {
  const sourcePath = (arg1 && typeof arg1 === 'object') ? arg1.sourcePath : arg1;
  const destinationPath = (arg1 && typeof arg1 === 'object') ? arg1.destinationPath : arg2;
  return copyStaged(sourcePath, destinationPath);
});

ipcMain.handle('save-staged-file', async (event, arg1, arg2) => {
  const sourcePath = (arg1 && typeof arg1 === 'object') ? arg1.sourcePath : arg1;
  const destinationPath = (arg1 && typeof arg1 === 'object') ? arg1.destinationPath : arg2;
  return copyStaged(sourcePath, destinationPath);
});

// Opens http(s) only, so a compromised renderer cannot launch an executable.
ipcMain.handle('open-external', async (event, targetUrl) => {
  try {
    const parsed = new URL(String(targetUrl || ''));
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: 'Only http and https links can be opened.' };
    }
    await shell.openExternal(parsed.toString());
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('reveal-in-folder', async (event, targetPath) => {
  try {
    if (!targetPath) return { ok: false, error: 'A path is required.' };
    shell.showItemInFolder(String(targetPath));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

// ---------------------------------------------------------------------------
// Quit cleanup — clear the ring, kill the child, free the port.
// ---------------------------------------------------------------------------

app.on('will-quit', (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();

  let done = false;
  const finish = async () => {
    if (done) return;
    done = true;
    try { if (serverProcess && !serverProcess.killed) serverProcess.kill(); } catch (_) { /* gone */ }
    // The child may be orphaned or replaced; make sure nothing holds 7800.
    await killPortHolders(SERVER_PORT);
    app.exit(0);
  };

  postJsonQuiet(SERVER_PORT, '/api/logs/clear', {}, 1500).then(finish, finish);
  // Never hang the quit on an unresponsive child (spec §10.1: 2.5 s cap).
  setTimeout(finish, 2500);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
