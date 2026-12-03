'use strict';

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { getIosRoot, getIosVenvDir } = require('./paths.cjs');
const { mapIosError } = require('./errors.cjs');

const PYMOBILEDEVICE3_PIN = '11.67.2';
const HOST_RE = /^[A-Za-z0-9._-]+$/;

let installPromise = null;
const setupClients = new Set();
const setupState = {
  stage: 'idle',
  logs: [],
  error: null,
};
const verifiedContracts = new Set();

function getAppDataRoot() {
  return getIosRoot();
}

function getVenvDir() {
  return getIosVenvDir();
}

function getVenvBin() {
  const venv = getVenvDir();
  return process.platform === 'win32'
    ? path.join(venv, 'Scripts', 'pymobiledevice3.exe')
    : path.join(venv, 'bin', 'pymobiledevice3');
}

function getVenvPython() {
  const venv = getVenvDir();
  return process.platform === 'win32'
    ? path.join(venv, 'Scripts', 'python.exe')
    : path.join(venv, 'bin', 'python');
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

async function resolveTool() {
  const envBin = process.env.PYMOBILEDEVICE3_BIN !== undefined
    ? process.env.PYMOBILEDEVICE3_BIN
    : process.env.IOS_TOOL_BIN;

  if (envBin !== undefined) {
    const trimmed = String(envBin || '').trim();
    if (trimmed && isExecutable(trimmed)) {
      const ver = await execQuick(trimmed, ['version']);
      const version = ver.code === 0 ? ver.stdout.trim().split(/\s+/).pop() : null;
      return { ready: true, source: 'env', path: trimmed, version };
    }
    return { ready: false, source: 'missing', path: null, version: null, envOverride: true };
  }

  const venvBin = getVenvBin();
  if (isExecutable(venvBin)) {
    const ver = await execQuick(venvBin, ['version']);
    if (ver.code === 0) {
      return {
        ready: true,
        source: 'venv',
        path: venvBin,
        version: ver.stdout.trim().split(/\s+/).pop() || PYMOBILEDEVICE3_PIN,
      };
    }
  }

  const exeName = process.platform === 'win32' ? ['pymobiledevice3.exe', 'pymobiledevice3'] : ['pymobiledevice3'];
  const pathBin = findInPath(exeName);
  if (pathBin) {
    const ver = await execQuick(pathBin, ['version']);
    if (ver.code === 0) {
      return {
        ready: true,
        source: 'path',
        path: pathBin,
        version: ver.stdout.trim().split(/\s+/).pop() || null,
      };
    }
  }

  return { ready: false, source: 'missing', path: null, version: null };
}

async function findUv() {
  const bundled = path.join(getAppDataRoot(), 'uv', process.platform === 'win32' ? 'uv.exe' : 'uv');
  if (isExecutable(bundled)) {
    const res = await execQuick(bundled, ['--version']);
    if (res.code === 0) return { path: bundled, version: res.stdout.trim() };
  }
  const names = process.platform === 'win32' ? ['uv.exe', 'uv'] : ['uv'];
  const inPath = findInPath(names);
  if (inPath) {
    const res = await execQuick(inPath, ['--version']);
    if (res.code === 0) return { path: inPath, version: res.stdout.trim() };
  }
  if (process.platform === 'darwin' && isExecutable('/opt/homebrew/bin/uv')) {
    const res = await execQuick('/opt/homebrew/bin/uv', ['--version']);
    if (res.code === 0) return { path: '/opt/homebrew/bin/uv', version: res.stdout.trim() };
  }
  return null;
}

async function findPython() {
  const candidates = process.platform === 'win32'
    ? ['python3.exe', 'python.exe', 'python3', 'python']
    : ['python3', 'python'];
  for (const name of candidates) {
    const bin = findInPath([name]);
    if (!bin) continue;
    const res = await execQuick(bin, ['--version']);
    if (res.code === 0) {
      const m = /Python\s+(\d+)\.(\d+)\.(\d+)/i.exec(res.stdout + res.stderr);
      if (m) {
        const major = Number(m[1]);
        const minor = Number(m[2]);
        if (major > 3 || (major === 3 && minor >= 9)) {
          return { path: bin, version: `${m[1]}.${m[2]}.${m[3]}` };
        }
      }
    }
  }
  return null;
}

async function checkWindowsDriver() {
  if (process.platform !== 'win32') return true;
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const supportDir = path.join(programFiles, 'Common Files', 'Apple', 'Mobile Device Support');
  const dirExists = fs.existsSync(supportDir);
  if (!dirExists) return false;
  const sc = await execQuick('sc', ['query', 'Apple Mobile Device Service']);
  return sc.code === 0 && /RUNNING|START_PENDING/i.test(sc.stdout);
}

function appendSetupLog(line) {
  try {
    const root = getAppDataRoot();
    fs.mkdirSync(root, { recursive: true });
    fs.appendFileSync(path.join(root, 'ios-setup.log'), `[${new Date().toISOString()}] ${line}\n`);
  } catch { /* best-effort */ }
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

function runStreamingStep(bin, args, label) {
  return new Promise((resolve, reject) => {
    const cmdLine = `${path.basename(bin)} ${args.join(' ')}`;
    appendSetupLog(`RUN ${cmdLine}`);
    emitSetup('log', { line: `$ ${cmdLine}` });
    const child = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, { PYTHONUNBUFFERED: '1' }),
    });
    const tail = [];
    let lastOutputAt = Date.now();
    const startedAt = lastOutputAt;
    const heartbeat = setInterval(() => {
      if (Date.now() - lastOutputAt >= 10000) {
        const secs = Math.round((Date.now() - startedAt) / 1000);
        emitSetup('log', { line: `… still working (${label}, ${secs}s elapsed)` });
        lastOutputAt = Date.now();
      }
    }, 5000);
    const pushTail = (line) => {
      const clean = line.replace(/\r$/, '').trimEnd();
      if (!clean) return;
      lastOutputAt = Date.now();
      tail.push(clean);
      if (tail.length > 40) tail.shift();
      appendSetupLog(clean);
      emitSetup('log', { line: clean });
    };
    let outPartial = '';
    let errPartial = '';
    child.stdout.on('data', (d) => {
      const parts = (outPartial + d.toString()).split(/\r?\n|\r/);
      outPartial = parts.pop();
      for (const p of parts) pushTail(p);
    });
    child.stderr.on('data', (d) => {
      const parts = (errPartial + d.toString()).split(/\r?\n|\r/);
      errPartial = parts.pop();
      for (const p of parts) pushTail(p);
    });
    child.on('error', (err) => {
      clearInterval(heartbeat);
      appendSetupLog(`ERR ${label}: ${err.message}`);
      reject(err);
    });
    child.on('close', (code) => {
      clearInterval(heartbeat);
      if (outPartial) pushTail(outPartial);
      if (errPartial) pushTail(errPartial);
      appendSetupLog(`EXIT ${label} code=${code}`);
      if (code === 0) return resolve();
      const err = new Error(`${label} failed with exit code ${code}`);
      err.stderrTail = tail;
      reject(err);
    });
  });
}

async function getSetupStatus() {
  const [tool, python, uv, driverOk] = await Promise.all([
    resolveTool(),
    findPython(),
    findUv(),
    checkWindowsDriver(),
  ]);
  let stage = 'ready';
  if (!driverOk) stage = 'needs-driver';
  else if (!tool.ready) {
    if (installPromise) stage = setupState.stage || 'installing';
    else if (setupState.stage === 'error') stage = 'error';
    else if (!uv && !python) stage = 'needs-prereq';
    else stage = 'needs-install';
  }
  return {
    ready: Boolean(tool.ready && driverOk),
    stage,
    source: tool.source,
    version: tool.version,
    path: tool.path,
    error: stage === 'error' ? setupState.error : null,
    extras: {
      python: python ? python.version : null,
      uv: uv ? uv.version : null,
      driverOk,
    },
  };
}

function startInstall() {
  if (installPromise) return { started: false, alreadyRunning: true, promise: installPromise };
  setupState.logs = [];
  setupState.error = null;

  installPromise = (async () => {
    try {
      const current = await resolveTool();
      if (current.ready) {
        emitSetup('done', { ok: true, tool: current });
        return { ok: true, tool: current };
      }
      if (current.envOverride) {
        const err = new Error('PYMOBILEDEVICE3_BIN / IOS_TOOL_BIN is set but not executable.');
        emitSetup('error', { ok: false, error: err.message });
        return { ok: false, error: err.message };
      }

      const driverOk = await checkWindowsDriver();
      if (!driverOk) {
        const msg = 'Apple Mobile Device Support is missing. Install classic iTunes for Windows (not the Microsoft Store Apple Devices app).';
        emitSetup('stage', { stage: 'needs-driver', url: 'https://www.apple.com/itunes/download/win64' });
        emitSetup('error', { ok: false, stage: 'needs-driver', error: msg });
        return { ok: false, stage: 'needs-driver', error: msg };
      }

      const root = getAppDataRoot();
      const venvDir = getVenvDir();
      fs.mkdirSync(root, { recursive: true });

      const uv = await findUv();
      if (uv) {
        emitSetup('stage', { stage: 'creating-venv', method: 'uv' });
        await runStreamingStep(uv.path, ['venv', '--python', '3.12', venvDir], 'uv venv');
        emitSetup('stage', { stage: 'installing-pymobiledevice3', method: 'uv' });
        await runStreamingStep(uv.path, ['pip', 'install', '--python', getVenvPython(), `pymobiledevice3==${PYMOBILEDEVICE3_PIN}`], 'uv pip install');
      } else {
        const py = await findPython();
        if (!py) {
          emitSetup('stage', { stage: 'needs-prereq', reason: 'uv' });
          emitSetup('error', { ok: false, stage: 'needs-prereq', reason: 'uv', error: 'Neither uv nor Python 3.9+ was found.' });
          return { ok: false, stage: 'needs-prereq', reason: 'uv' };
        }
        emitSetup('stage', { stage: 'creating-venv', method: 'venv' });
        await runStreamingStep(py.path, ['-m', 'venv', venvDir], 'python3 -m venv');
        emitSetup('stage', { stage: 'upgrading-pip', method: 'venv' });
        await runStreamingStep(getVenvPython(), ['-m', 'pip', 'install', '--upgrade', 'pip'], 'pip upgrade');
        emitSetup('stage', { stage: 'installing-pymobiledevice3', method: 'venv' });
        await runStreamingStep(getVenvPython(), ['-m', 'pip', 'install', `pymobiledevice3==${PYMOBILEDEVICE3_PIN}`], 'pip install pymobiledevice3');
      }

      const verified = await resolveTool();
      emitSetup('stage', { stage: 'ready' });
      emitSetup('done', { ok: verified.ready, tool: verified });
      return { ok: verified.ready, tool: verified };
    } catch (err) {
      const tail = Array.isArray(err.stderrTail) ? err.stderrTail.slice(-40) : [];
      emitSetup('stage', { stage: 'error' });
      emitSetup('error', { ok: false, error: String(err.message || err), stderrTail: tail });
      return { ok: false, error: String(err.message || err), stderrTail: tail };
    } finally {
      installPromise = null;
    }
  })();

  return { started: true, alreadyRunning: false, promise: installPromise };
}

async function probeContract(binPath) {
  if (!binPath) return { ok: false, code: 'TOOL_MISSING', missing: ['pymobiledevice3'] };
  if (verifiedContracts.has(binPath)) return { ok: true, missing: [] };

  const groups = [
    ['usbmux', '--help'],
    ['syslog', '--help'],
    ['apps', '--help'],
    ['developer', 'core-device', '--help'],
    ['mounter', '--help'],
    ['diagnostics', '--help'],
    ['amfi', '--help'],
  ];

  const missing = [];
  for (const args of groups) {
    const res = await execQuick(binPath, args, 8000);
    if (res.code !== 0) {
      missing.push(args.slice(0, -1).join(' '));
    }
  }
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'TOOL_CONTRACT_MISMATCH',
      status: 503,
      missing,
      message: `Installed tool is missing expected subcommands (${missing.join(', ')}). Reinstall the managed copy.`,
    };
  }
  verifiedContracts.add(binPath);
  return { ok: true, missing: [] };
}

function mapToolError(stderr, code) {
  return mapIosError(stderr, code);
}

async function runTool(argv, { udid, timeoutMs = 30000, maxBytes = 32 * 1024 * 1024, json = true } = {}) {
  const tool = await resolveTool();
  if (!tool.ready || !tool.path) {
    return {
      code: -1,
      stdout: '',
      stderr: '',
      data: null,
      error: {
        code: 'TOOL_MISSING',
        status: 503,
        message: 'pymobiledevice3 is not installed. Run Setup to install it.',
      },
    };
  }

  const finalArgs = [...argv];
  if (udid) {
    if (!HOST_RE.test(udid)) {
      return {
        code: -1,
        stdout: '',
        stderr: '',
        data: null,
        error: { code: 'INVALID_INPUT', status: 400, message: 'Invalid UDID.' },
      };
    }
    finalArgs.push('--udid', udid);
  }

  return new Promise((resolve) => {
    const child = spawn(tool.path, finalArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let done = false;

    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      let data = null;
      if (json && stdout.trim()) {
        try {
          data = JSON.parse(stdout);
        } catch {
          data = null;
        }
      }
      const mapped = code !== 0 ? mapToolError(stderr || stdout, code) : null;
      resolve({ code, stdout, stderr, data, error: mapped });
    };

    const abort = (note) => {
      if (done) return;
      stderr += note;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(-1);
    };

    const timer = setTimeout(() => abort('\nTool command timed out'), timeoutMs);

    child.stdout.on('data', (d) => {
      stdout += d.toString();
      if (maxBytes > 0 && stdout.length + stderr.length > maxBytes) {
        abort('\nTool output exceeded maxBytes limit');
      }
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (maxBytes > 0 && stdout.length + stderr.length > maxBytes) {
        abort('\nTool output exceeded maxBytes limit');
      }
    });
    child.on('error', (err) => {
      stderr += String(err.message || err);
      finish(-1);
    });
    child.on('close', (code) => finish(code === null ? 1 : code));
  });
}

async function spawnTool(argv, { udid } = {}) {
  const tool = await resolveTool();
  if (!tool.ready || !tool.path) {
    const err = new Error('pymobiledevice3 is not installed.');
    err.code = 'TOOL_MISSING';
    throw err;
  }
  const finalArgs = [...argv];
  if (udid) finalArgs.push('--udid', udid);
  return spawn(tool.path, finalArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
}

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}

async function runAfcShell(udid, bundleId, remotePath, timeoutMs = 10000) {
  const tool = await resolveTool();
  if (!tool.ready || !tool.path) {
    return { ok: false, code: 'TOOL_MISSING', status: 503, error: 'pymobiledevice3 is not installed.' };
  }
  const isMedia = !bundleId || bundleId === '__media__';
  return new Promise((resolve) => {
    const args = isMedia
      ? ['afc', 'shell', '--udid', udid]
      : ['apps', 'afc', bundleId, '--udid', udid];
    const child = spawn(tool.path, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let done = false;
    const cleanRel = String(remotePath || '').replace(/^\/+/, '');
    const mediaTarget = cleanRel ? `/${cleanRel}` : '/';
    const appTarget = cleanRel || '.';

    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, code: 'TIMEOUT', status: 504, error: 'AFC shell timed out.' });
    }, timeoutMs);

    child.stdout.on('data', (d) => {
      stdout += stripAnsi(d.toString());
      const lines = stdout.split(/\r?\n/);
      const last = lines[lines.length - 1] || '';
      if (lines.length > 2 && (/:\s*.*>\s*$/.test(last) || /\]\$\s*$/.test(last))) {
        finish({ ok: true, stdout, stderr });
      }
    });
    child.stderr.on('data', (d) => { stderr += stripAnsi(d.toString()); });
    child.on('error', (err) => finish({ ok: false, code: 'TOOL_ERROR', status: 500, error: String(err.message || err) }));
    child.on('close', () => finish({ ok: true, stdout, stderr }));

    if (isMedia) {
      child.stdin.write(`ls -l "${mediaTarget}"\nexit\n`);
    } else {
      child.stdin.write(`cd ${appTarget}\nls -l\nexit\n`);
    }
  });
}

function parseAfcLsLong(stdout) {
  const entries = [];
  const lines = String(stdout || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    const m = /^([d\-l])[rwx\-]{9}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+([A-Z][a-z]{2}\s+\d+\s+[\d:]+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const type = m[1];
    const size = Number(m[2]) || 0;
    const mtimeStr = m[3];
    const parsedTime = Date.parse(`${mtimeStr} ${new Date().getFullYear()}`);
    const mtime = Number.isFinite(parsedTime) ? parsedTime : 0;
    const name = m[4].trim();
    if (!name || name === '.' || name === '..') continue;
    entries.push({
      name,
      isDir: type === 'd',
      size,
      mtime,
    });
  }
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return entries;
}

function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
}

function normalizeDevices(raw) {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.devices) ? raw.devices : []);
  const out = [];
  for (const item of list) {
    const udid = pick(item, ['udid', 'UniqueDeviceID', 'SerialNumber', 'serial', 'Identifier']);
    if (!udid) continue;
    const connRaw = String(pick(item, ['ConnectionType', 'connection_type', 'connection', 'transport']) || 'usb').toLowerCase();
    const connection = connRaw.includes('net') || connRaw.includes('wifi') ? 'wifi' : 'usb';
    out.push({
      udid: String(udid),
      name: String(pick(item, ['DeviceName', 'name', 'deviceName']) || udid),
      model: String(pick(item, ['ProductType', 'model', 'productType', 'HardwareModel']) || ''),
      productType: String(pick(item, ['ProductType', 'productType', 'model']) || ''),
      iosVersion: String(pick(item, ['ProductVersion', 'productVersion', 'iosVersion', 'ios_version']) || ''),
      connection,
      paired: item.paired !== undefined ? Boolean(item.paired) : true,
      devMode: item.devMode !== undefined ? Boolean(item.devMode) : undefined,
      ddi: item.ddi !== undefined ? Boolean(item.ddi) : undefined,
      tunnel: item.tunnel || undefined,
    });
  }
  return out;
}

function normalizeDeviceInfo(raw, udid) {
  const d = (raw && typeof raw === 'object') ? raw : {};
  return {
    name: String(pick(d, ['DeviceName', 'name']) || udid || ''),
    model: String(pick(d, ['ProductType', 'HardwareModel', 'model']) || ''),
    productType: String(pick(d, ['ProductType', 'productType']) || ''),
    iosVersion: String(pick(d, ['ProductVersion', 'productVersion', 'iosVersion', 'ios_version']) || ''),
    build: String(pick(d, ['BuildVersion', 'build', 'buildVersion']) || ''),
    udid: String(pick(d, ['UniqueDeviceID', 'udid']) || udid || ''),
    serial: String(pick(d, ['SerialNumber', 'serial']) || ''),
    connection: String(pick(d, ['ConnectionType', 'connection_type', 'connection']) || 'usb').toLowerCase().includes('net') ? 'wifi' : 'usb',
    storage: d.storage || { total: Number(d.TotalDiskCapacity || 0), available: Number(d.TotalDataAvailable || 0) },
    battery: d.battery || { capacity: Number(d.BatteryCurrentCapacity || 0), charging: Boolean(d.BatteryIsCharging), externalConnected: Boolean(d.ExternalChargeCapable) },
  };
}

function normalizeApps(raw) {
  if (!raw) return [];
  const entries = Array.isArray(raw)
    ? raw
    : Object.entries(raw).map(([bundleId, info]) => Object.assign({ CFBundleIdentifier: bundleId }, info));
  return entries.map((app) => {
    const appType = String(pick(app, ['ApplicationType', 'type']) || 'User');
    return {
      appId: String(pick(app, ['CFBundleIdentifier', 'bundleId', 'identifier', 'BundleIdentifier']) || ''),
      name: String(pick(app, ['CFBundleDisplayName', 'CFBundleName', 'name', 'DisplayName']) || ''),
      version: String(pick(app, ['CFBundleShortVersionString', 'CFBundleVersion', 'version']) || ''),
      system: appType.toLowerCase() === 'system',
      size: app.StaticDiskUsage !== undefined ? Number(app.StaticDiskUsage) : undefined,
    };
  }).filter((a) => a.appId);
}

function normalizeProcesses(raw) {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.processes) ? raw.processes : []);
  return list.map((p) => ({
    pid: Number(pick(p, ['pid', 'Pid', 'PID']) || 0),
    name: String(pick(p, ['name', 'Name', 'executableName']) || ''),
    bundleId: String(pick(p, ['bundleId', 'bundleIdentifier', 'CFBundleIdentifier']) || ''),
    executable: String(pick(p, ['executable', 'path', 'realApplicationName']) || ''),
  })).filter((p) => p.pid > 0);
}

function normalizeEntries(raw) {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.entries) ? raw.entries : []);
  return list.map((e) => {
    if (typeof e === 'string') {
      const isDir = e.endsWith('/');
      return { name: isDir ? e.slice(0, -1) : e, isDir, size: 0, mtime: 0 };
    }
    const rawMtime = Number(pick(e, ['mtime', 'MTime', 'st_mtime']) || 0);
    const mtime = rawMtime > 0 && rawMtime < 1e11 ? rawMtime * 1000 : rawMtime;
    return {
      name: String(pick(e, ['name', 'Name', 'filename']) || ''),
      isDir: Boolean(e.isDir !== undefined ? e.isDir : (e.type === 'Directory' || e.is_dir)),
      size: Number(pick(e, ['size', 'Size', 'st_size']) || 0),
      mtime,
    };
  }).filter((e) => e.name && e.name !== '.' && e.name !== '..');
}

async function runToolWithProgress(argv, { udid, timeoutMs = 120000, onOutput } = {}) {
  const tool = await resolveTool();
  if (!tool.ready || !tool.path) {
    return {
      child: null,
      cancel: () => {},
      promise: Promise.resolve({
        code: -1,
        stdout: '',
        stderr: '',
        cancelled: false,
        error: {
          code: 'TOOL_MISSING',
          status: 503,
          message: 'pymobiledevice3 is not installed. Run Setup to install it.',
        },
      }),
    };
  }

  const finalArgs = [...argv];
  if (udid) {
    if (!HOST_RE.test(udid)) {
      return {
        child: null,
        cancel: () => {},
        promise: Promise.resolve({
          code: -1,
          stdout: '',
          stderr: '',
          cancelled: false,
          error: { code: 'INVALID_INPUT', status: 400, message: 'Invalid UDID.' },
        }),
      };
    }
    finalArgs.push('--udid', udid);
  }

  const child = spawn(tool.path, finalArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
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
      const mapped = code !== 0 ? mapToolError(stderr || stdout, code) : null;
      resolve({ code, stdout, stderr, cancelled: false, error: mapped });
    };

    const timer = setTimeout(() => {
      if (done) return;
      stderr += '\nTool command timed out';
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(-1);
    }, timeoutMs);

    const handleChunk = (chunk, isStderr) => {
      const str = chunk.toString();
      if (isStderr) stderr += str;
      else stdout += str;
      if (onOutput) {
        try { onOutput(str, isStderr); } catch { /* ignore */ }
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

  return { child, cancel, promise };
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolve(true));
    });
  });
}

async function findFreePort(start = 8100, end = 8199) {
  for (let p = start; p <= end; p++) {
    if (await isPortFree(p)) return p;
  }
  return null;
}

module.exports = {
  PYMOBILEDEVICE3_PIN,
  HOST_RE,
  getAppDataRoot,
  resolveTool,
  getSetupStatus,
  startInstall,
  addSetupClient,
  probeContract,
  runTool,
  runToolWithProgress,
  spawnTool,
  findFreePort,
  runAfcShell,
  parseAfcLsLong,
  mapToolError,
  normalizeDevices,
  normalizeDeviceInfo,
  normalizeApps,
  normalizeProcesses,
  normalizeEntries,
};
