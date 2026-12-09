'use strict';

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const { getPlatformToolsDir } = require('./paths.cjs');
const { makeError, mapAdbError } = require('./errors.cjs');
const scrcpyMirror = require('./scrcpy-mirror.cjs');
const {
  createPreviewSession,
  buildPreviewPayload,
  kindFromName,
  magicKind,
  hexHeader,
  isProbablyUtf8,
  parseProgressChunk,
  PULL_TIMEOUT_MS,
  PREVIEW_TIMEOUT_MS,
  TEXT_PREVIEW_MAX,
  BINARY_PREVIEW_MAX,
  MEDIA_PREVIEW_MAX,
} = require('./core.cjs');

const HOST_RE = /^[A-Za-z0-9._:-]+$/;
const PKG_RE = /^[A-Za-z0-9._-]+$/;
const RING_MAX = 20000;
const MAX_PLATFORM_TOOLS_BYTES = 64 * 1024 * 1024;
const STAT_PREFIX_BYTES = 4096;

let adbInstallPromise = null;
const setupClients = new Set();
const setupState = {
  stage: 'idle',
  logs: [],
  error: null,
};

const logStateObj = {
  child: null,
  running: false,
  deviceId: null,
  filters: null,
  startedAt: null,
  buffer: [],
  partial: '',
  stopping: false,
  restarting: false,
  broadcaster: null,
  clients: new Set(),
};

function setLogBroadcaster(fn) {
  logStateObj.broadcaster = typeof fn === 'function' ? fn : null;
}

function broadcastLog(event, data) {
  if (logStateObj.broadcaster) {
    logStateObj.broadcaster(event, data);
  }
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of logStateObj.clients) {
    try { res.write(payload); } catch { logStateObj.clients.delete(res); }
  }
}

function isExecutable(candidate) {
  if (!candidate) return false;
  try {
    fs.accessSync(candidate, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function findInPath(names) {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (isExecutable(full)) return full;
    }
  }
  return null;
}

function execQuick(bin, args, timeoutMs = 5000) {
  return new Promise((resolve) => {
    execFile(bin, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

async function resolveAdb() {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';

  // 1. ADB_BIN (highest priority test/escape override; never auto-install)
  if (process.env.ADB_BIN !== undefined) {
    const trimmed = String(process.env.ADB_BIN || '').trim();
    if (trimmed && isExecutable(trimmed)) {
      const ver = await execQuick(trimmed, ['version']);
      const m = /version\s+([^\s]+)/i.exec(ver.stdout);
      return { ready: true, source: 'env', path: trimmed, version: m ? m[1] : null };
    }
    return { ready: false, source: 'missing', path: null, version: null, envOverride: true };
  }

  // 2. ADB_PATH
  if (process.env.ADB_PATH !== undefined) {
    const configured = String(process.env.ADB_PATH || '').trim();
    if (configured) {
      let resolved = null;
      if (path.isAbsolute(configured) || configured.includes('/') || configured.includes('\\')) {
        if (isExecutable(configured)) resolved = configured;
      } else {
        resolved = findInPath([configured]);
      }
      if (resolved) {
        const ver = await execQuick(resolved, ['version']);
        const m = /version\s+([^\s]+)/i.exec(ver.stdout);
        return { ready: true, source: 'env', path: resolved, version: m ? m[1] : null };
      }
    }
    return { ready: false, source: 'missing', path: null, version: null, envOverride: true };
  }

  // 3. Managed directory
  const managed = path.join(getPlatformToolsDir(), exe);
  if (isExecutable(managed)) {
    const ver = await execQuick(managed, ['version']);
    const m = /version\s+([^\s]+)/i.exec(ver.stdout);
    return { ready: true, source: 'managed', path: managed, version: m ? m[1] : null };
  }

  // 4. PATH
  const inPath = findInPath([exe]);
  if (inPath) {
    const ver = await execQuick(inPath, ['version']);
    const m = /version\s+([^\s]+)/i.exec(ver.stdout);
    return { ready: true, source: 'path', path: inPath, version: m ? m[1] : null };
  }

  // 5. ANDROID_SDK_ROOT / ANDROID_HOME / OS defaults
  const sdkRoots = [process.env.ANDROID_SDK_ROOT, process.env.ANDROID_HOME];
  if (process.platform === 'darwin') {
    sdkRoots.push(path.join(os.homedir(), 'Library', 'Android', 'sdk'));
  } else if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) sdkRoots.push(path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'));
    if (process.env.USERPROFILE) sdkRoots.push(path.join(process.env.USERPROFILE, 'AppData', 'Local', 'Android', 'Sdk'));
  } else {
    sdkRoots.push(path.join(os.homedir(), 'Android', 'Sdk'));
  }
  for (const root of sdkRoots.filter(Boolean)) {
    const candidate = path.join(root, 'platform-tools', exe);
    if (isExecutable(candidate)) {
      const ver = await execQuick(candidate, ['version']);
      const m = /version\s+([^\s]+)/i.exec(ver.stdout);
      return { ready: true, source: 'sdk', path: candidate, version: m ? m[1] : null };
    }
  }

  // 6. Homebrew /usr/local on macOS
  if (process.platform === 'darwin') {
    for (const candidate of ['/opt/homebrew/bin/adb', '/usr/local/bin/adb']) {
      if (isExecutable(candidate)) {
        const ver = await execQuick(candidate, ['version']);
        const m = /version\s+([^\s]+)/i.exec(ver.stdout);
        return { ready: true, source: 'path', path: candidate, version: m ? m[1] : null };
      }
    }
  }

  return { ready: false, source: 'missing', path: null, version: null };
}

function emitSetup(event, data) {
  if (event === 'stage') setupState.stage = data.stage || setupState.stage;
  if (event === 'log' && data.line) {
    setupState.logs.push(data.line);
    if (setupState.logs.length > 200) setupState.logs.shift();
  }
  if (event === 'error') setupState.error = data.error || 'Setup failed';
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of setupClients) {
    try { res.write(payload); } catch { setupClients.delete(res); }
  }
}

function addSetupClient(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('retry: 2000\n\n');
  setupClients.add(res);
  res.write(`event: init\ndata: ${JSON.stringify({ stage: setupState.stage, logs: setupState.logs, error: setupState.error })}\n\n`);
  const ping = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(ping); setupClients.delete(res); }
  }, 15000);
  req.on('close', () => {
    clearInterval(ping);
    setupClients.delete(res);
  });
}

function platformToolsUrl() {
  if (process.platform === 'darwin') return 'https://dl.google.com/android/repository/platform-tools-latest-darwin.zip';
  if (process.platform === 'win32') return 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip';
  if (process.platform === 'linux') return 'https://dl.google.com/android/repository/platform-tools-latest-linux.zip';
  throw new Error(`Automatic ADB installation is not supported on ${process.platform}.`);
}

function isAllowedPlatformToolsHost(hostname) {
  return hostname === 'dl.google.com' || hostname === 'redirector.gvt1.com' ||
    hostname.endsWith('.googleusercontent.com');
}

function downloadPlatformTools(urlText, destination, redirects = 0) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(urlText); }
    catch { return reject(new Error('Invalid Android Platform-Tools download URL.')); }
    if (url.protocol !== 'https:' || !isAllowedPlatformToolsHost(url.hostname)) {
      return reject(new Error('The Android Platform-Tools download redirected to an untrusted host.'));
    }
    if (redirects > 5) return reject(new Error('Too many redirects while downloading Android Platform-Tools.'));

    const request = https.get(url, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        downloadPlatformTools(new URL(response.headers.location, url).toString(), destination, redirects + 1)
          .then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`Android Platform-Tools download failed (HTTP ${response.statusCode || 'unknown'}).`));
        return;
      }
      const length = Number(response.headers['content-length'] || 0);
      if (length > MAX_PLATFORM_TOOLS_BYTES) {
        response.destroy();
        reject(new Error('Android Platform-Tools archive exceeded the download size limit.'));
        return;
      }

      const output = fs.createWriteStream(destination, { flags: 'wx' });
      let received = 0;
      response.on('data', (chunk) => {
        received += chunk.length;
        if (received > MAX_PLATFORM_TOOLS_BYTES) {
          request.destroy(new Error('Android Platform-Tools archive exceeded the download size limit.'));
        }
      });
      output.once('error', reject);
      output.once('finish', resolve);
      response.once('error', reject);
      response.pipe(output);
    });
    request.setTimeout(120000, () => request.destroy(new Error('Android Platform-Tools download timed out.')));
    request.once('error', reject);
  });
}

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, Object.assign({ encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, options), (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || err.message || '').trim();
        return reject(new Error(detail || `Could not run ${path.basename(file)}.`));
      }
      resolve(String(stdout || ''));
    });
  });
}

function validatePlatformToolsArchive(entries) {
  const paths = entries.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
  if (!paths.length) throw new Error('Android Platform-Tools archive is empty.');
  for (const entry of paths) {
    const normalized = entry.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) ||
        normalized.split('/').includes('..') ||
        (normalized !== 'platform-tools' && !normalized.startsWith('platform-tools/'))) {
      throw new Error('Android Platform-Tools archive contained an unsafe file path.');
    }
  }
}

async function installPlatformTools() {
  const downloadUrl = platformToolsUrl();
  const targetDir = getPlatformToolsDir();
  const parentDir = path.dirname(targetDir);
  await fs.promises.mkdir(parentDir, { recursive: true });
  const workDir = await fs.promises.mkdtemp(path.join(parentDir, '.adb-platform-tools-'));
  const archivePath = path.join(workDir, 'platform-tools.zip');
  const extractDir = path.join(workDir, 'extract');
  const executable = process.platform === 'win32' ? 'adb.exe' : 'adb';

  try {
    emitSetup('stage', { stage: 'downloading-platform-tools' });
    emitSetup('log', { line: `Downloading ${downloadUrl}` });
    await downloadPlatformTools(downloadUrl, archivePath);
    await fs.promises.mkdir(extractDir);
    emitSetup('stage', { stage: 'extracting-platform-tools' });
    emitSetup('log', { line: 'Extracting Android Platform-Tools…' });
    const archiveEntries = process.platform === 'win32'
      ? await execFileAsync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-tf', archivePath])
      : await execFileAsync('/usr/bin/unzip', ['-Z1', archivePath]);
    validatePlatformToolsArchive(archiveEntries);
    if (process.platform === 'win32') {
      await execFileAsync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'),
        ['-xf', archivePath, '-C', extractDir]);
    } else {
      await execFileAsync('/usr/bin/unzip', ['-q', archivePath, '-d', extractDir]);
    }

    const extractedDir = path.join(extractDir, 'platform-tools');
    const extractedAdb = path.join(extractedDir, executable);
    if (!isExecutable(extractedAdb)) throw new Error('ADB was missing from the downloaded Platform-Tools archive.');
    if (process.platform !== 'win32') await fs.promises.chmod(extractedAdb, 0o755);
    await execFileAsync(extractedAdb, ['version'], { timeout: 10000 });

    await fs.promises.rm(targetDir, { recursive: true, force: true });
    await fs.promises.rename(extractedDir, targetDir);
    return path.join(targetDir, executable);
  } finally {
    await fs.promises.rm(workDir, { recursive: true, force: true });
  }
}

async function setupStatus() {
  const adb = await resolveAdb();
  let stage = 'ready';
  if (!adb.ready) {
    if (adbInstallPromise) stage = setupState.stage || 'installing';
    else if (setupState.stage === 'error') stage = 'error';
    else stage = 'needs-install';
  }
  return {
    ready: Boolean(adb.ready),
    stage,
    source: adb.source,
    version: adb.version,
    path: adb.path,
    error: stage === 'error' ? setupState.error : null,
    extras: {},
  };
}

function startInstall() {
  if (adbInstallPromise) return { started: false, alreadyRunning: true, promise: adbInstallPromise };
  setupState.logs = [];
  setupState.error = null;

  adbInstallPromise = (async () => {
    try {
      const current = await resolveAdb();
      if (current.ready) {
        emitSetup('done', { ok: true, tool: current });
        return { ok: true, tool: current };
      }
      if (current.envOverride) {
        const msg = 'ADB_BIN / ADB_PATH is set but not executable.';
        emitSetup('error', { ok: false, error: msg });
        return { ok: false, error: msg };
      }
      await installPlatformTools();
      const verified = await resolveAdb();
      emitSetup('stage', { stage: 'ready' });
      emitSetup('done', { ok: verified.ready, tool: verified });
      return { ok: verified.ready, tool: verified };
    } catch (err) {
      const msg = String(err.message || err);
      emitSetup('stage', { stage: 'error' });
      emitSetup('error', { ok: false, error: msg });
      return { ok: false, error: msg };
    } finally {
      adbInstallPromise = null;
    }
  })();

  return { started: true, alreadyRunning: false, promise: adbInstallPromise };
}

async function init() {
  return resolveAdb();
}

function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function stripPrefix(deviceId) {
  const s = String(deviceId || '').trim();
  const serial = s.startsWith('android:') ? s.slice('android:'.length) : s;
  if (!serial || !HOST_RE.test(serial)) return null;
  return serial;
}

function validateAndroidPath(rawPath) {
  const p = String(rawPath === undefined || rawPath === null ? '' : rawPath).trim();
  if (!p || p.length > 1024 || !p.startsWith('/')) return null;
  const segs = p.split('/');
  if (segs.some((seg) => seg === '..')) return null;
  return p;
}

function isAdbServerListening(port = 5037, host = '127.0.0.1', timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* ignore */ }
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function cleanAdbEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('ELECTRON_') || key.startsWith('GOOGLE_API_')) {
      delete env[key];
    }
  }
  return env;
}

async function ensureAdbServer(adbPath, { timeoutMs = 7000 } = {}) {
  if (await isAdbServerListening()) return { ok: true, alreadyRunning: true };
  try {
    const child = spawn(adbPath, ['start-server'], {
      detached: true,
      stdio: 'ignore',
      env: cleanAdbEnv(),
    });
    child.unref();
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }

  const deadline = Date.now() + Math.max(1500, timeoutMs);
  while (Date.now() < deadline) {
    if (await isAdbServerListening()) return { ok: true, alreadyRunning: false };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return { ok: false, error: 'ADB server did not start listening on tcp:5037.' };
}

async function runAdb(args, { timeoutMs = 15000, maxBytes = 0, binary = false } = {}) {
  const adb = await resolveAdb();
  if (!adb.ready || !adb.path) {
    return {
      code: -1,
      stdout: binary ? Buffer.alloc(0) : '',
      stderr: '',
      error: {
        code: 'TOOL_MISSING',
        status: 503,
        message: 'ADB is not installed. Run Setup to download Android Platform-Tools.',
      },
    };
  }

  const cmd = Array.isArray(args) ? String(args[0] || '') : '';
  if (cmd !== 'kill-server' && cmd !== 'start-server') {
    const ensured = await ensureAdbServer(adb.path);
    if (!ensured.ok) {
      return {
        code: -1,
        stdout: binary ? Buffer.alloc(0) : '',
        stderr: ensured.error || 'ADB server could not be started.',
        error: {
          code: 'TOOL_ERROR',
          status: 503,
          message: ensured.error || 'ADB server could not be started.',
        },
      };
    }
  }

  return new Promise((resolve) => {
    const child = spawn(adb.path, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const outChunks = [];
    let outLen = 0;
    let stderr = '';
    let done = false;

    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const buf = Buffer.concat(outChunks);
      const stdout = binary ? buf : buf.toString('utf8');
      const errText = stderr || (binary ? '' : stdout);
      const mapped = code !== 0 ? mapAdbError(errText, code) : null;
      resolve({ code, stdout, stderr, error: mapped });
    };

    const abort = (note) => {
      if (done) return;
      stderr += note;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(-1);
    };

    const timer = setTimeout(() => abort('\nadb timed out'), timeoutMs);

    child.stdout.on('data', (d) => {
      outChunks.push(d);
      outLen += d.length;
      if (maxBytes > 0 && outLen + stderr.length > maxBytes) {
        abort('\nadb output exceeded the limit');
      }
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (maxBytes > 0 && outLen + stderr.length > maxBytes) {
        abort('\nadb output exceeded the limit');
      }
    });
    child.on('error', (err) => {
      stderr += String(err.message || err);
      finish(-1);
    });
    child.on('close', (code) => finish(code === null ? 1 : code));
  });
}

function parseAdbDevicesRaw(raw) {
  const devices = [];
  for (const line of String(raw || '').split('\n').slice(1)) {
    if (!line.trim()) continue;
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const kv = {};
    for (const tok of parts.slice(2)) {
      const idx = tok.indexOf(':');
      if (idx > 0) kv[tok.slice(0, idx)] = tok.slice(idx + 1);
    }
    const isTcp = serial.includes(':') && !serial.startsWith('usb:');
    devices.push({
      serial,
      state,
      model: kv.model || '',
      product: kv.product || '',
      device: kv.device || '',
      transport: isTcp ? 'tcp' : 'usb',
    });
  }
  return devices;
}

function computeAndroidCapabilities(state) {
  if (state === 'device') {
    return [
      'logs',
      'files',
      'files.sdcard',
      'files.appPrivate',
      'files.pullFolder',
      'apps',
      'apps.install',
      'apps.uninstall',
      'screenshot',
      'mirror',
      'device.reboot',
      'adb.restart',
      'adb.kill',
      'connect.tcp',
    ];
  }
  return ['adb.restart', 'adb.kill', 'connect.tcp'];
}

async function listDevices() {
  const res = await runAdb(['devices', '-l'], { timeoutMs: 10000 });
  if (res.error && res.error.code === 'TOOL_MISSING') {
    const err = new Error(res.error.message);
    err.code = 'TOOL_MISSING';
    throw err;
  }
  if (res.code !== 0) {
    const err = new Error(res.stderr.trim() || 'adb devices failed');
    err.code = (res.error && res.error.code) || 'TOOL_ERROR';
    throw err;
  }

  const parsed = parseAdbDevicesRaw(res.stdout);
  const devices = await Promise.all(parsed.map(async (d) => {
    let osVersion = '';
    let friendlyName = d.model ? d.model.replace(/_/g, ' ') : d.serial;
    if (d.state === 'device') {
      const propRes = await runAdb(['-s', d.serial, 'shell', 'getprop ro.build.version.release'], { timeoutMs: 3000 });
      if (propRes.code === 0) {
        osVersion = propRes.stdout.trim();
      }
    }
    return {
      id: `android:${d.serial}`,
      platform: 'android',
      name: friendlyName,
      model: d.model || d.device || '',
      osVersion,
      connection: d.transport,
      state: d.state,
      capabilities: computeAndroidCapabilities(d.state),
      meta: {
        serial: d.serial,
        transport: d.transport,
        product: d.product,
        device: d.device,
      },
    };
  }));

  return devices;
}

async function deviceInfo(deviceId) {
  const serial = stripPrefix(deviceId);
  if (!serial) return makeError('INVALID_INPUT', 'Valid Android deviceId is required.');

  const listRes = await runAdb(['devices', '-l'], { timeoutMs: 8000 });
  if (listRes.error && listRes.error.code === 'TOOL_MISSING') return makeError('TOOL_MISSING', listRes.error.message);
  const parsed = parseAdbDevicesRaw(listRes.stdout).find((d) => d.serial === serial);
  if (!parsed) return makeError('NO_DEVICE', `Android device ${serial} not found.`);

  let osVersion = '';
  let build = '';
  let name = parsed.model ? parsed.model.replace(/_/g, ' ') : serial;
  let battery = null;
  let storage = null;

  if (parsed.state === 'device') {
    const [verRes, buildRes, batRes, dfRes] = await Promise.all([
      runAdb(['-s', serial, 'shell', 'getprop ro.build.version.release'], { timeoutMs: 4000 }),
      runAdb(['-s', serial, 'shell', 'getprop ro.build.id'], { timeoutMs: 4000 }),
      runAdb(['-s', serial, 'shell', 'dumpsys battery'], { timeoutMs: 4000 }),
      runAdb(['-s', serial, 'shell', 'df -k /sdcard 2>/dev/null || df -k /data'], { timeoutMs: 4000 }),
    ]);
    if (verRes.code === 0) osVersion = verRes.stdout.trim();
    if (buildRes.code === 0) build = buildRes.stdout.trim();
    if (batRes.code === 0) {
      const levelM = /level:\s*(\d+)/i.exec(batRes.stdout);
      const acM = /AC powered:\s*(true|false)/i.exec(batRes.stdout);
      const usbM = /USB powered:\s*(true|false)/i.exec(batRes.stdout);
      const statusM = /status:\s*(\d+)/i.exec(batRes.stdout);
      if (levelM) {
        const externalConnected = (acM && acM[1] === 'true') || (usbM && usbM[1] === 'true');
        const charging = (statusM && statusM[1] === '2') || externalConnected;
        battery = { capacity: Number(levelM[1]), charging: Boolean(charging), externalConnected: Boolean(externalConnected) };
      }
    }
    if (dfRes.code === 0) {
      const lines = dfRes.stdout.trim().split(/\r?\n/);
      const last = lines[lines.length - 1] || '';
      const cols = last.trim().split(/\s+/);
      if (cols.length >= 4 && /^\d+$/.test(cols[1]) && /^\d+$/.test(cols[3])) {
        storage = { total: Number(cols[1]) * 1024, available: Number(cols[3]) * 1024 };
      }
    }
  }

  return {
    ok: true,
    info: {
      id: `android:${serial}`,
      platform: 'android',
      name,
      model: parsed.model || parsed.device || '',
      osVersion,
      build,
      connection: parsed.transport,
      state: parsed.state,
      battery,
      storage,
      capabilities: computeAndroidCapabilities(parsed.state),
      android: {
        serial,
        product: parsed.product,
        device: parsed.device,
        transport: parsed.transport,
      },
      ios: null,
    },
  };
}

function parseLogcatLine(rawLine) {
  const line = rawLine.replace(/\r$/, '');
  // Threadtime: 12-02 16:30:00.123  1234  5678 I Unity   : message
  const tm = /^(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+)\s+(\d+)\s+\d+\s+([VDIWEFA])\s+([^:]+):\s*(.*)$/.exec(line);
  if (tm) {
    const lvlMap = { V: 'Verbose', D: 'Debug', I: 'Info', W: 'Warning', E: 'Error', F: 'Fatal', A: 'Assert' };
    return {
      t: line,
      ts: tm[1],
      pid: Number(tm[2]),
      level: lvlMap[tm[3]] || tm[3],
      tag: tm[4].trim(),
      message: tm[5],
    };
  }
  // Brief: I/Unity( 1234): message
  const bm = /^([VDIWEFA])\/([^(]+)\(\s*(\d+)\):\s*(.*)$/.exec(line);
  if (bm) {
    const lvlMap = { V: 'Verbose', D: 'Debug', I: 'Info', W: 'Warning', E: 'Error', F: 'Fatal', A: 'Assert' };
    return {
      t: line,
      pid: Number(bm[3]),
      level: lvlMap[bm[1]] || bm[1],
      tag: bm[2].trim(),
      message: bm[4],
    };
  }
  return { t: line };
}

function pushLogLine(rawLine) {
  if (!rawLine) return;
  const rec = parseLogcatLine(rawLine);
  logStateObj.buffer.push(rec);
  if (logStateObj.buffer.length > RING_MAX) logStateObj.buffer.shift();
  broadcastLog('line', rec);
}

async function stopLogs() {
  const child = logStateObj.child;
  if (!child) return { ok: true, running: false };
  return new Promise((resolve) => {
    logStateObj.stopping = true;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, running: false });
    };
    const killTimer = setTimeout(() => {
      if (logStateObj.child === child) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
      done();
    }, 2000);
    child.once('close', () => {
      clearTimeout(killTimer);
      done();
    });
    try { child.kill('SIGTERM'); } catch {
      clearTimeout(killTimer);
      done();
    }
  });
}

async function startLogs(deviceId, filters = {}) {
  const serial = stripPrefix(deviceId);
  if (!serial) return makeError('INVALID_INPUT', 'Valid Android deviceId is required.');

  const adb = await resolveAdb();
  if (!adb.ready || !adb.path) {
    return makeError('TOOL_MISSING', 'ADB is not installed. Run Setup to download Android Platform-Tools.');
  }

  if (logStateObj.child) {
    logStateObj.restarting = true;
    try {
      await stopLogs();
    } finally {
      logStateObj.restarting = false;
    }
  }

  let tags = [];
  if (Array.isArray(filters.tags)) {
    tags = filters.tags.map((t) => String(t).trim()).filter(Boolean);
  } else if (typeof filters.tags === 'string') {
    tags = filters.tags.split(',').map((t) => t.trim()).filter(Boolean);
  }
  const isAll = tags.length === 0 || (tags.length === 1 && (tags[0] === '*' || tags[0].toLowerCase() === 'all')) || filters.preset === 'all';
  const tagArg = isAll ? '' : tags.join(',');
  if (tagArg && !HOST_RE.test(tagArg.replace(/,/g, ''))) {
    return makeError('INVALID_INPUT', 'Invalid tags. Use letters, digits, dots, colons, dashes, commas.');
  }

  const normalizedFilters = {
    preset: filters.preset || (isAll ? 'all' : 'custom'),
    tags: isAll ? [] : tags,
    process: filters.process || '',
    subsystems: [],
    categories: [],
    matches: Array.isArray(filters.matches) ? filters.matches : [],
    noDebug: Boolean(filters.noDebug),
  };

  const logcatArgs = ['-s', serial, 'logcat'];
  if (tagArg) logcatArgs.push('-s', tagArg);

  const child = spawn(adb.path, logcatArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  logStateObj.child = child;
  logStateObj.running = true;
  logStateObj.deviceId = `android:${serial}`;
  logStateObj.filters = normalizedFilters;
  logStateObj.startedAt = Date.now();
  logStateObj.partial = '';
  logStateObj.stopping = false;

  child.stdout.on('data', (d) => {
    const text = logStateObj.partial + d.toString();
    const lines = text.split('\n');
    logStateObj.partial = lines.pop();
    for (const line of lines) pushLogLine(line);
  });

  child.stderr.on('data', (d) => {
    const text = d.toString();
    for (const line of text.split('\n')) {
      if (line.trim()) pushLogLine(line);
    }
    broadcastLog('stderr', { t: text });
  });

  child.on('error', (err) => {
    broadcastLog('status', { state: 'error', message: String(err.message || err) });
    logStateObj.running = false;
    logStateObj.child = null;
  });

  child.on('close', (code) => {
    if (logStateObj.partial) {
      pushLogLine(logStateObj.partial);
      logStateObj.partial = '';
    }
    const wasRunning = logStateObj.running;
    const deliberate = logStateObj.stopping;
    const restarting = logStateObj.restarting;
    if (logStateObj.child === child) {
      logStateObj.running = false;
      logStateObj.child = null;
      logStateObj.stopping = false;
    }
    if (wasRunning && !restarting) {
      if (deliberate || code === 0) {
        broadcastLog('status', { state: 'stopped', code: code === null ? 0 : code });
      } else {
        broadcastLog('status', {
          state: 'error',
          code: 'LOGCAT_EXITED',
          message: `logcat exited with code ${code}. Check the device connection, then start the capture again.`,
        });
      }
    }
  });

  broadcastLog('status', { state: 'started', tags: tagArg || 'All', filters: normalizedFilters });
  return { ok: true, running: true, filters: normalizedFilters };
}

function clearLogs() {
  logStateObj.buffer = [];
  broadcastLog('cleared', {});
  return { ok: true };
}

function addLogClient(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('retry: 2000\n\n');
  logStateObj.clients.add(res);
  const send = (event, data) => {
    try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }
    catch { logStateObj.clients.delete(res); }
  };
  send('init', {
    running: logStateObj.running,
    filters: logStateObj.filters,
    lineCount: logStateObj.buffer.length,
    startedAt: logStateObj.startedAt,
    platform: 'android',
  });
  if (logStateObj.buffer.length) send('backlog', logStateObj.buffer);
  const ping = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(ping); logStateObj.clients.delete(res); }
  }, 15000);
  req.on('close', () => {
    clearInterval(ping);
    logStateObj.clients.delete(res);
  });
}

function logState() {
  return {
    running: logStateObj.running,
    deviceId: logStateObj.deviceId,
    filters: logStateObj.filters,
    lineCount: logStateObj.buffer.length,
    startedAt: logStateObj.startedAt,
    buffer: logStateObj.buffer,
    platform: 'android',
  };
}

function shellPrefix(target) {
  if (target && target.kind === 'appPrivate') {
    const pkg = String(target.package || '').trim();
    if (!pkg || !PKG_RE.test(pkg)) return null;
    return `run-as ${shq(pkg)} `;
  }
  return '';
}

function toolResultError(res, fallback) {
  if (res.error) return makeError(res.error.code, res.error.message, { status: res.error.status, hint: res.error.hint, output: res.stderr.trim() || undefined });
  return makeError('TOOL_ERROR', res.stderr.trim() || res.stdout.trim() || fallback || 'ADB command failed.');
}

async function listDir(deviceId, target, remotePath) {
  const serial = stripPrefix(deviceId);
  const p = validateAndroidPath(remotePath || '/sdcard');
  const prefix = shellPrefix(target);
  if (!serial || !p || prefix === null) {
    return makeError('PATH_DENIED', 'Valid Android deviceId, target, and absolute path required.');
  }
  const res = await runAdb(['-s', serial, 'shell', `${prefix}ls -1Ap ${shq(p)}`], { timeoutMs: 20000 });
  if (res.code !== 0) return toolResultError(res, 'Failed to list directory.');
  const entries = res.stdout.split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean).map((raw) => {
    const isDir = raw.endsWith('/');
    return {
      name: isDir ? raw.slice(0, -1) : raw,
      isDir,
      size: 0,
      mtime: 0,
    };
  }).filter((e) => e.name && e.name !== '.' && e.name !== '..');
  entries.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
  return { ok: true, path: p, entries };
}

async function statPath(deviceId, target, remotePath) {
  const serial = stripPrefix(deviceId);
  const p = validateAndroidPath(remotePath);
  const prefix = shellPrefix(target);
  if (!serial || !p || prefix === null) {
    return makeError('PATH_DENIED', 'Valid Android deviceId, target, and absolute path required.');
  }
  const res = await runAdb(['-s', serial, 'shell', `${prefix}stat -c '%s %Y %F' -- ${shq(p)} 2>/dev/null`], { timeoutMs: 10000 });
  if (res.code !== 0) return toolResultError(res, 'No such path on the device.');
  const parts = res.stdout.trim().split(/\s+/);
  const size = Number(parts[0]);
  const mtimeSec = Number(parts[1]);
  const typeStr = parts.slice(2).join(' ').toLowerCase();
  if (!Number.isFinite(size) || size < 0) return makeError('NOT_FOUND', 'Could not read file metadata.');
  return {
    ok: true,
    size,
    mtime: Number.isFinite(mtimeSec) ? mtimeSec * 1000 : 0,
    isDir: typeStr.includes('directory'),
  };
}

async function previewPath(deviceId, target, remotePath) {
  const serial = stripPrefix(deviceId);
  const p = validateAndroidPath(remotePath);
  const prefix = shellPrefix(target);
  if (!serial || !p || prefix === null) {
    return makeError('PATH_DENIED', 'Valid Android deviceId, target, and absolute path required.');
  }

  const statRes = await runAdb(['-s', serial, 'shell', `${prefix}stat -c '%s %Y' -- ${shq(p)} 2>/dev/null`], { timeoutMs: 10000 });
  if (statRes.code !== 0) return toolResultError(statRes, 'No such path on the device.');
  const totalSize = Number(statRes.stdout.trim().split(/\s+/)[0]);
  if (!Number.isFinite(totalSize) || totalSize < 0) return makeError('NOT_FOUND', 'Could not read file metadata.');

  const probeRes = await runAdb(['-s', serial, 'shell', `${prefix}dd if=${shq(p)} bs=1 count=${STAT_PREFIX_BYTES} 2>/dev/null | base64`], { timeoutMs: 10000, maxBytes: 32 * 1024 });
  if (probeRes.code !== 0) return toolResultError(probeRes, 'Could not read the file.');
  const prefixBuf = Buffer.from(probeRes.stdout.replace(/\s/g, ''), 'base64');
  const nameKind = kindFromName(p);
  const magic = magicKind(prefixBuf);
  const detected = magic || nameKind || (isProbablyUtf8(prefixBuf)
    ? { kind: 'text', mime: 'text/plain' }
    : { kind: 'binary', mime: 'application/octet-stream' });

  if (detected.kind === 'image' || detected.kind === 'video' || detected.kind === 'audio' || detected.kind === 'pdf' || detected.kind === 'doc') {
    if (totalSize > MEDIA_PREVIEW_MAX) {
      return {
        ok: true,
        kind: detected.kind,
        mime: detected.mime,
        encoding: 'url',
        url: null,
        content: hexHeader(prefixBuf),
        bytesRead: 0,
        totalSize,
        truncated: true,
      };
    }
    const session = createPreviewSession(path.posix.basename(p));
    let pullRes;
    if (target && target.kind === 'appPrivate') {
      const catRes = await runAdb(['-s', serial, 'exec-out', `run-as ${shq(target.package)} cat ${shq(p)}`], { timeoutMs: PREVIEW_TIMEOUT_MS, binary: true });
      if (catRes.code === 0) fs.writeFileSync(session.localPath, catRes.stdout);
      pullRes = catRes;
    } else {
      pullRes = await runAdb(['-s', serial, 'pull', p, session.localPath], { timeoutMs: PREVIEW_TIMEOUT_MS });
    }
    if (pullRes.code !== 0) {
      fs.rmSync(session.sessionDir, { recursive: true, force: true });
      return toolResultError(pullRes, 'Failed to stage preview file.');
    }
    return buildPreviewPayload(session);
  }

  const maxBytes = detected.kind === 'text' || detected.kind === 'plist' ? TEXT_PREVIEW_MAX : BINARY_PREVIEW_MAX;
  const readBytes = Math.min(totalSize, maxBytes);
  let contentBuffer = prefixBuf;
  if (readBytes > prefixBuf.length) {
    const readRes = await runAdb(['-s', serial, 'shell', `${prefix}dd if=${shq(p)} bs=1 count=${readBytes} 2>/dev/null | base64`], { timeoutMs: 20000, maxBytes: maxBytes * 2 });
    if (readRes.code !== 0) return toolResultError(readRes, 'Could not read the file.');
    contentBuffer = Buffer.from(readRes.stdout.replace(/\s/g, ''), 'base64');
  }

  const truncated = totalSize > contentBuffer.length;
  if ((detected.kind === 'text' || detected.kind === 'plist') && isProbablyUtf8(contentBuffer)) {
    return {
      ok: true,
      kind: detected.kind,
      mime: detected.mime,
      encoding: 'utf8',
      content: contentBuffer.toString('utf8'),
      url: null,
      bytesRead: contentBuffer.length,
      totalSize,
      truncated,
    };
  }
  return {
    ok: true,
    kind: 'binary',
    mime: 'application/octet-stream',
    encoding: 'base64',
    content: hexHeader(contentBuffer),
    url: null,
    bytesRead: contentBuffer.length,
    totalSize,
    truncated,
  };
}

function runAdbWithProgress(adbPath, args, { timeoutMs = PULL_TIMEOUT_MS, onProgress, signal } = {}) {
  const child = spawn(adbPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let cancelled = false;
  let done = false;

  const cancel = () => {
    if (done || cancelled) return;
    cancelled = true;
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    setTimeout(() => {
      if (!done) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }, 2000);
  };

  if (signal) {
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  }

  const promise = new Promise((resolve) => {
    let stdout = '';
    let stderr = '';

    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (cancelled) {
        return resolve({
          code: -1,
          stdout,
          stderr,
          cancelled: true,
          error: { code: 'PULL_CANCELLED', status: 409, message: 'Pull cancelled.' },
        });
      }
      const mapped = code !== 0 ? mapAdbError(stderr || stdout, code) : null;
      resolve({ code, stdout, stderr, cancelled: false, error: mapped });
    };

    const timer = setTimeout(() => {
      if (done) return;
      stderr += '\nadb timed out';
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(-1);
    }, timeoutMs);

    const handleChunk = (chunk, isStderr) => {
      const str = chunk.toString();
      if (isStderr) stderr += str;
      else stdout += str;
      if (onProgress) {
        const parsed = parseProgressChunk(str);
        if (parsed) {
          try { onProgress(parsed.percent); } catch { /* ignore */ }
        }
      }
    };

    child.stdout.on('data', (d) => handleChunk(d, false));
    child.stderr.on('data', (d) => handleChunk(d, true));
    child.on('error', (err) => {
      stderr += String(err.message || err);
      finish(-1);
    });
    child.on('close', (code) => finish(code === null ? 1 : code));
  });

  return { cancel, promise };
}

async function pullPath(deviceId, target, remotePath, { localPath, onProgress, signal } = {}) {
  const serial = stripPrefix(deviceId);
  const p = validateAndroidPath(remotePath);
  if (!serial || !p || !localPath) {
    return makeError('PATH_DENIED', 'Valid Android deviceId, path, and localPath required.');
  }
  const adb = await resolveAdb();
  if (!adb.ready || !adb.path) {
    return makeError('TOOL_MISSING', 'ADB is not installed.');
  }
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  const { promise } = runAdbWithProgress(adb.path, ['-s', serial, 'pull', p, localPath], {
    timeoutMs: PULL_TIMEOUT_MS,
    onProgress,
    signal,
  });
  const res = await promise;
  if (res.cancelled) return makeError('PULL_CANCELLED', 'Pull cancelled.');
  if (res.code !== 0) return toolResultError(res, 'adb pull failed.');
  return { ok: true, localPath };
}

async function pullFolder(deviceId, target, remotePath, { localDir, onProgress, signal } = {}) {
  const serial = stripPrefix(deviceId);
  const p = validateAndroidPath(remotePath || '/sdcard');
  if (!serial || !p || !localDir) {
    return makeError('PATH_DENIED', 'Valid Android deviceId, path, and localDir required.');
  }
  const adb = await resolveAdb();
  if (!adb.ready || !adb.path) {
    return makeError('TOOL_MISSING', 'ADB is not installed.');
  }
  const { promise } = runAdbWithProgress(adb.path, ['-s', serial, 'pull', p, localDir], {
    timeoutMs: PULL_TIMEOUT_MS,
    onProgress,
    signal,
  });
  const res = await promise;
  if (res.cancelled) return makeError('PULL_CANCELLED', 'Pull cancelled.');
  if (res.code !== 0) return toolResultError(res, 'adb pull folder failed.');
  return { ok: true, localDir };
}

async function pushFiles(deviceId, target, dir, localPaths, { overwrite = false } = {}) {
  const serial = stripPrefix(deviceId);
  const targetDir = validateAndroidPath(dir);
  if (!serial || !targetDir || !Array.isArray(localPaths) || localPaths.length === 0) {
    return makeError('INVALID_INPUT', 'Valid deviceId, target directory, and localPaths[] required.');
  }

  const results = [];
  for (const lpRaw of localPaths) {
    const localPath = String(lpRaw || '').trim();
    const name = path.basename(localPath || 'file');
    if (!localPath || !path.isAbsolute(localPath)) {
      results.push({ localPath, name, status: 'failed', bytes: 0, error: 'Local path must be absolute.' });
      continue;
    }
    let localStat;
    try { localStat = fs.statSync(localPath); }
    catch {
      results.push({ localPath, name, status: 'failed', bytes: 0, error: 'Local file not found.' });
      continue;
    }
    if (!localStat.isFile()) {
      results.push({ localPath, name, status: 'failed', bytes: 0, error: 'Only files can be pushed.' });
      continue;
    }

    const remoteFile = path.posix.join(targetDir, name);
    if (!overwrite) {
      const existsRes = await runAdb(['-s', serial, 'shell', `stat -c '%s' -- ${shq(remoteFile)} 2>/dev/null`], { timeoutMs: 8000 });
      if (existsRes.code === 0 && /^\d+$/.test(existsRes.stdout.trim())) {
        results.push({ localPath, name, status: 'skipped', bytes: localStat.size });
        continue;
      }
    }

    const timeoutMs = Math.min(600000, 30000 + Math.ceil(localStat.size / (1024 * 1024)) * 2000);
    const pushRes = await runAdb(['-s', serial, 'push', localPath, remoteFile], { timeoutMs });
    if (pushRes.code !== 0) {
      results.push({
        localPath,
        name,
        status: 'failed',
        bytes: 0,
        error: (pushRes.stderr || pushRes.stdout || 'adb push failed.').trim(),
      });
      continue;
    }

    const probe = await runAdb(['-s', serial, 'shell', `stat -c '%s' -- ${shq(remoteFile)} 2>/dev/null`], { timeoutMs: 15000 });
    const remoteSize = probe.code === 0 ? Number(String(probe.stdout).trim()) : -1;
    if (remoteSize !== localStat.size) {
      results.push({
        localPath,
        name,
        status: 'failed',
        bytes: localStat.size,
        error: `SIZE_MISMATCH (expected ${localStat.size}, got ${remoteSize})`,
      });
      continue;
    }
    results.push({ localPath, name, status: 'pushed', bytes: localStat.size });
  }

  return { ok: true, results };
}

async function deletePath(deviceId, target, remotePath) {
  const serial = stripPrefix(deviceId);
  const p = validateAndroidPath(remotePath);
  const prefix = shellPrefix(target);
  if (!serial || !p || prefix === null || p === '/' || p === '/sdcard') {
    return makeError('PATH_DENIED', 'Valid Android deviceId and deletable path required.');
  }
  const res = await runAdb(['-s', serial, 'shell', `${prefix}rm -rf -- ${shq(p)}`], { timeoutMs: 20000 });
  if (res.code !== 0) return toolResultError(res, 'Failed to delete path.');
  return { ok: true };
}

async function listApps(deviceId) {
  const serial = stripPrefix(deviceId);
  if (!serial) return makeError('INVALID_INPUT', 'Valid Android deviceId is required.');
  const [userRes, sysRes] = await Promise.all([
    runAdb(['-s', serial, 'shell', 'pm list packages -3'], { timeoutMs: 15000 }),
    runAdb(['-s', serial, 'shell', 'pm list packages -s'], { timeoutMs: 15000 }),
  ]);
  if (userRes.code !== 0 && sysRes.code !== 0) {
    return toolResultError(userRes, 'Failed to list packages.');
  }
  const apps = [];
  const seen = new Set();
  const parsePm = (stdout, system) => {
    for (const line of String(stdout || '').split(/\r?\n/)) {
      const m = /^package:([^\s]+)/.exec(line.trim());
      if (!m) continue;
      const appId = m[1];
      if (seen.has(appId)) continue;
      seen.add(appId);
      apps.push({ appId, name: appId, system });
    }
  };
  if (userRes.code === 0) parsePm(userRes.stdout, false);
  if (sysRes.code === 0) parsePm(sysRes.stdout, true);
  apps.sort((a, b) => a.appId.localeCompare(b.appId));
  return { ok: true, apps };
}

async function installApp(deviceId, localPath) {
  const serial = stripPrefix(deviceId);
  const lp = String(localPath || '').trim();
  if (!serial) return makeError('INVALID_INPUT', 'Valid Android deviceId is required.');
  if (!lp || !path.isAbsolute(lp) || !fs.existsSync(lp)) {
    return makeError('INVALID_INPUT', 'Choose an existing local .apk path.');
  }
  const res = await runAdb(['-s', serial, 'install', '-r', lp], { timeoutMs: 300000 });
  if (res.code !== 0) return toolResultError(res, 'APK install failed.');
  return { ok: true, appId: path.basename(lp, path.extname(lp)) };
}

async function launchApp(deviceId, appId) {
  const serial = stripPrefix(deviceId);
  const pkg = String(appId || '').trim();
  if (!serial || !pkg || !PKG_RE.test(pkg)) return makeError('INVALID_INPUT', 'Valid deviceId and appId required.');
  const res = await runAdb(['-s', serial, 'shell', `monkey -p ${shq(pkg)} -c android.intent.category.LAUNCHER 1`], { timeoutMs: 15000 });
  if (res.code !== 0) return toolResultError(res, 'Failed to launch app.');
  return { ok: true };
}

async function terminateApp(deviceId, appId) {
  const serial = stripPrefix(deviceId);
  const pkg = String(appId || '').trim();
  if (!serial || !pkg || !PKG_RE.test(pkg)) return makeError('INVALID_INPUT', 'Valid deviceId and appId required.');
  const res = await runAdb(['-s', serial, 'shell', `am force-stop ${shq(pkg)}`], { timeoutMs: 15000 });
  if (res.code !== 0) return toolResultError(res, 'Failed to terminate app.');
  return { ok: true };
}

async function uninstallApp(deviceId, appId) {
  const serial = stripPrefix(deviceId);
  const pkg = String(appId || '').trim();
  if (!serial || !pkg || !PKG_RE.test(pkg)) return makeError('INVALID_INPUT', 'Valid deviceId and appId required.');
  const res = await runAdb(['-s', serial, 'uninstall', pkg], { timeoutMs: 60000 });
  if (res.code !== 0) return toolResultError(res, 'Failed to uninstall app.');
  return { ok: true };
}

async function screenshot(deviceId, localPath) {
  const serial = stripPrefix(deviceId);
  if (!serial || !localPath) return makeError('INVALID_INPUT', 'Valid deviceId and localPath required.');
  // Collect as Buffer directly (never string-concatenated) to avoid CRLF corruption on Windows.
  const res = await runAdb(['-s', serial, 'exec-out', 'screencap', '-p'], { timeoutMs: 30000, binary: true });
  if (res.code !== 0) return toolResultError(res, 'Failed to capture screenshot.');
  if (!Buffer.isBuffer(res.stdout) || res.stdout.length < 8) {
    return makeError('TOOL_ERROR', 'Screenshot output was empty.');
  }
  fs.writeFileSync(localPath, res.stdout);
  return { ok: true, localPath };
}

async function reboot(deviceId) {
  const serial = stripPrefix(deviceId);
  if (!serial) return makeError('INVALID_INPUT', 'Valid Android deviceId is required.');
  const res = await runAdb(['-s', serial, 'reboot'], { timeoutMs: 20000 });
  if (res.code !== 0) return toolResultError(res, 'Failed to reboot device.');
  return { ok: true };
}

async function findFreePort(start = 27183, end = 27283) {
  for (let port = start; port <= end; port++) {
    const ok = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.listen(port, '127.0.0.1', () => {
        srv.close(() => resolve(true));
      });
    });
    if (ok) return port;
  }
  return null;
}

const mirrorDeps = {
  resolveAdb,
  ensureAdbServer,
  cleanAdbEnv,
  findFreePort,
};

async function action(deviceId, act, args = {}) {
  if (act === 'adb.kill') {
    scrcpyMirror.stopAllSessions();
    await stopLogs();
    const res = await runAdb(['kill-server'], { timeoutMs: 10000 });
    const output = (res.stdout + res.stderr).trim();
    if (res.code !== 0) return toolResultError(res, 'adb kill-server failed.');
    return { ok: true, output };
  }
  if (act === 'adb.restart') {
    scrcpyMirror.stopAllSessions();
    await stopLogs();
    const adb = await resolveAdb();
    if (!adb.ready || !adb.path) {
      return makeError('TOOL_MISSING', 'ADB is not installed. Run Setup to download Android Platform-Tools.');
    }
    const killRes = await runAdb(['kill-server'], { timeoutMs: 10000 });
    if (killRes.code !== 0) return toolResultError(killRes, 'adb kill-server failed.');

    const killDeadline = Date.now() + 4000;
    while (Date.now() < killDeadline) {
      if (!(await isAdbServerListening())) break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }

    const started = await ensureAdbServer(adb.path, { timeoutMs: 8000 });
    if (!started.ok) {
      return makeError('TOOL_ERROR', started.error || 'adb start-server failed.');
    }
    const output = started.alreadyRunning
      ? '* daemon already running on tcp:5037'
      : '* daemon not running; starting now at tcp:5037\n* daemon started successfully';
    return { ok: true, output };
  }
  if (act === 'connect') {
    let host = String(args.host || '').trim();
    if (!host || !HOST_RE.test(host)) {
      return makeError('INVALID_INPUT', 'Invalid host. Use an IP or hostname, optionally with :port.');
    }
    if (!host.includes(':')) host += ':5555';
    const res = await runAdb(['connect', host], { timeoutMs: 15000 });
    const output = (res.stdout + res.stderr).trim();
    const isSuccess = /connected to/i.test(output) && !/failed|cannot|unable|refused|timed\s*out/i.test(output);
    if (!isSuccess) {
      return makeError('TOOL_ERROR', output || `Failed to connect to ${host}`, { status: 400, output });
    }
    return { ok: true, host, output };
  }
  if (act === 'pair') {
    const host = String(args.host || '').trim();
    const code = String(args.code || '').trim();
    if (!host || !HOST_RE.test(host)) {
      return makeError('INVALID_INPUT', 'Invalid pairing host. Use the IP and port shown on the phone, for example 192.168.1.42:37123.');
    }
    if (!/:\d+$/.test(host)) {
      return makeError('INVALID_INPUT', 'Pairing host must include the port shown on the phone, for example 192.168.1.42:37123.');
    }
    if (!/^\d{6}$/.test(code)) {
      return makeError('INVALID_INPUT', 'Pairing code must be exactly 6 digits.');
    }
    const res = await runAdb(['pair', host, code], { timeoutMs: 20000 });
    const output = (res.stdout + res.stderr).trim();
    const isSuccess = /successfully paired/i.test(output) && !/failed|cannot|unable|refused|timed\s*out/i.test(output);
    if (res.code !== 0 || !isSuccess) {
      let message = output || `Failed to pair with ${host}`;
      if (/wrong|incorrect|invalid|code/i.test(output)) message = output;
      else if (/refused|unreachable|timed\s*out|no route|cannot connect/i.test(output)) message = output;
      else if (/already paired/i.test(output)) message = output;
      return makeError('TOOL_ERROR', message, { status: 400, output, host });
    }
    return { ok: true, host, output };
  }
  if (act === 'tcpip') {
    const serial = stripPrefix(deviceId);
    if (!serial) return makeError('INVALID_INPUT', 'Valid Android deviceId is required.');
    const portRaw = args.port === undefined || args.port === null || args.port === '' ? 5555 : Number(args.port);
    const port = Number.isInteger(portRaw) ? portRaw : NaN;
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      return makeError('INVALID_INPUT', 'TCP/IP port must be a whole number between 1 and 65535.');
    }
    const res = await runAdb(['-s', serial, 'tcpip', String(port)], { timeoutMs: 15000 });
    const output = (res.stdout + res.stderr).trim();
    if (res.code !== 0 || /error|unable|failed/i.test(output)) {
      return makeError('TOOL_ERROR', output || `Failed to switch ${serial} to TCP/IP mode.`, { status: 400, output });
    }

    const ipCmds = [
      ['-s', serial, 'shell', "ip -f inet addr show wlan0 | grep -oE 'inet [0-9.]+' | cut -d' ' -f2"],
      ['-s', serial, 'shell', "ip route get 1.1.1.1 2>/dev/null | grep -oE 'src [0-9.]+' | cut -d' ' -f2"],
      ['-s', serial, 'shell', "getprop dhcp.wlan0.ipaddress"],
    ];
    let deviceIp = null;
    for (const cmdArgs of ipCmds) {
      const ipRes = await runAdb(cmdArgs, { timeoutMs: 5000 });
      const candidate = String(ipRes.stdout || '').trim().split(/\s+/)[0];
      if (ipRes.code === 0 && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(candidate) && candidate !== '0.0.0.0') {
        deviceIp = candidate;
        break;
      }
    }
    const connectHost = deviceIp ? `${deviceIp}:${port}` : null;
    return { ok: true, port, deviceIp, connectHost, output };
  }
  if (act === 'disconnect') {
    const host = String(args.host || '').trim();
    if (host && !HOST_RE.test(host)) return makeError('INVALID_INPUT', 'Invalid host.');
    const cmdArgs = host ? ['disconnect', host] : ['disconnect'];
    const res = await runAdb(cmdArgs, { timeoutMs: 10000 });
    if (res.code !== 0) return toolResultError(res, 'adb disconnect failed.');
    return { ok: true, output: (res.stdout + res.stderr).trim() };
  }
  if (act === 'mirror.capability') {
    const serial = stripPrefix(deviceId);
    if (!serial) return makeError('INVALID_INPUT', 'Valid Android deviceId is required.');
    return scrcpyMirror.getCapability(serial, mirrorDeps);
  }
  if (act === 'mirror.status') {
    const serial = stripPrefix(deviceId);
    if (!serial) return makeError('INVALID_INPUT', 'Valid Android deviceId is required.');
    return scrcpyMirror.getSessionStatus(serial);
  }
  if (act === 'mirror.stop') {
    const serial = stripPrefix(deviceId);
    if (!serial) return makeError('INVALID_INPUT', 'Valid Android deviceId is required.');
    scrcpyMirror.stopSession(serial);
    return { ok: true };
  }
  if (act === 'mirror.start') {
    const serial = stripPrefix(deviceId);
    if (!serial) return makeError('INVALID_INPUT', 'Valid Android deviceId is required.');
    return scrcpyMirror.startSession(serial, args, mirrorDeps);
  }
  return makeError('NOT_FOUND', `Unknown Android action: ${act}`);
}

function attachMirrorWebSocket(deviceId, wsClient) {
  const serial = stripPrefix(deviceId);
  if (!serial) {
    wsClient.close(1008, 'Invalid deviceId');
    return false;
  }
  return scrcpyMirror.attachWebSocket(serial, wsClient);
}

function cleanupAllMirrors() {
  scrcpyMirror.stopAllSessions();
}

module.exports = {
  platform: 'android',
  init,
  setupStatus,
  startInstall,
  addSetupClient,
  probe: async () => {
    const adb = await resolveAdb();
    if (!adb.ready) return { ok: false, code: 'TOOL_MISSING', missing: ['adb'] };
    return { ok: true, missing: [] };
  },
  listDevices,
  deviceInfo,
  startLogs,
  stopLogs,
  clearLogs,
  addLogClient,
  logState,
  setLogBroadcaster,
  listDir,
  statPath,
  previewPath,
  pullPath,
  pullFolder,
  pushFiles,
  deletePath,
  listApps,
  installApp,
  launchApp,
  terminateApp,
  uninstallApp,
  screenshot,
  reboot,
  action,
  attachMirrorWebSocket,
  cleanupAllMirrors,
};
