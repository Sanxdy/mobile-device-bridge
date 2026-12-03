'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const tool = require('./ios-tool.cjs');
const syslog = require('./ios-syslog.cjs');
const { makeError } = require('./errors.cjs');
const {
  createPreviewSession,
  buildPreviewPayload,
  parseProgressChunk,
  PULL_TIMEOUT_MS,
  CONTAINER_PULL_TIMEOUT_MS,
  PREVIEW_TIMEOUT_MS,
} = require('./core.cjs');

const BUNDLE_ID_RE = /^[A-Za-z0-9.-]+$/;
const ALLOWED_DOMAINS = new Set([
  'appDataContainer',
  'temporary',
  'systemCrashLogs',
  'appGroupDataContainer',
  'Media',
]);

const MIRROR_CAP_TTL_MS = 60 * 1000;
const mirrorCapCache = new Map();
const mirrorSessions = new Map();

function stripPrefix(deviceId) {
  const s = String(deviceId || '').trim();
  const udid = s.startsWith('ios:') ? s.slice('ios:'.length) : s;
  if (!udid || !tool.HOST_RE.test(udid)) return null;
  return udid;
}

function validateRelPath(rawPath, { allowEmpty = false } = {}) {
  const p = String(rawPath === undefined || rawPath === null ? '' : rawPath).trim();
  if (!p) return allowEmpty ? '' : null;
  if (p.length > 1024 || p.startsWith('/') || p.startsWith('\\')) return null;
  const parts = p.split(/[\\/]+/);
  if (parts.some((seg) => seg === '..')) return null;
  return parts.filter(Boolean).join('/');
}

function resolveTarget(target) {
  if (!target || target.kind === 'media') {
    return { media: true, bundleId: '__media__', domain: 'Media' };
  }
  const bundleId = String(target.bundleId || target.package || '').trim();
  const domain = String(target.domain || 'appDataContainer').trim();
  if (!bundleId || bundleId.length > 256 || !BUNDLE_ID_RE.test(bundleId)) return null;
  if (!ALLOWED_DOMAINS.has(domain)) return null;
  return { media: false, bundleId, domain };
}

function toolResultError(resTool, fallbackMsg) {
  if (resTool && resTool.error) {
    return makeError(resTool.error.code, resTool.error.message, {
      status: resTool.error.status,
      hint: resTool.error.hint,
      output: (resTool.stderr || resTool.stdout || '').trim() || undefined,
    });
  }
  const output = ((resTool && (resTool.stderr || resTool.stdout)) || '').trim();
  return makeError('TOOL_ERROR', output || fallbackMsg || 'Tool command failed.', {
    output: output || undefined,
  });
}

function computeIosCapabilities({ paired = true, devMode = true } = {}) {
  if (!paired) {
    return ['device.pair', 'device.wifi'];
  }
  const caps = [
    'logs',
    'files',
    'files.media',
    'files.pullFolder',
    'apps',
    'apps.uninstall',
    'device.reboot',
    'device.pair',
    'device.devmode',
    'device.wifi',
  ];
  if (devMode) {
    caps.push(
      'files.appPrivate',
      'files.container',
      'apps.install',
      'screenshot',
      'screenshot.rotate',
      'crashlogs',
      'device.ddi',
      'mirror'
    );
  }
  return caps;
}

function stopMirrorSession(udid) {
  const sess = mirrorSessions.get(udid);
  if (!sess) return false;
  mirrorSessions.delete(udid);
  if (sess.child) {
    try { sess.child.kill('SIGTERM'); } catch { /* ignore */ }
    setTimeout(() => {
      try { sess.child.kill('SIGKILL'); } catch { /* ignore */ }
    }, 1500);
  }
  return true;
}

function cleanupAllMirrors() {
  for (const udid of Array.from(mirrorSessions.keys())) {
    stopMirrorSession(udid);
  }
}

function pruneDisconnectedMirrors(devices) {
  if (!Array.isArray(devices)) return;
  const connected = new Set(devices.map((d) => d.meta && d.meta.udid).filter(Boolean));
  for (const udid of Array.from(mirrorSessions.keys())) {
    if (!connected.has(udid)) stopMirrorSession(udid);
  }
}

async function listDevices() {
  const res = await tool.runTool(['usbmux', 'list'], { timeoutMs: 15000 });
  if (res.error && res.error.code === 'TOOL_MISSING') {
    const err = new Error(res.error.message);
    err.code = 'TOOL_MISSING';
    throw err;
  }
  if (res.code !== 0) {
    const err = new Error((res.error && res.error.message) || res.stderr.trim() || 'usbmux list failed');
    err.code = (res.error && res.error.code) || 'TOOL_ERROR';
    throw err;
  }
  const rawList = tool.normalizeDevices(res.data || []);
  const devices = await Promise.all(rawList.map(async (d) => {
    let devMode = d.devMode !== undefined ? d.devMode : true;
    let ddi = d.ddi !== undefined ? d.ddi : true;
    if (d.paired && d.devMode === undefined) {
      const dmRes = await tool.runTool(['amfi', 'developer-mode-status'], { udid: d.udid, timeoutMs: 4000 });
      if (dmRes.code === 0) {
        if (dmRes.data && dmRes.data.enabled !== undefined) devMode = Boolean(dmRes.data.enabled);
        else if (/false|disabled|off/i.test(dmRes.stdout)) devMode = false;
      }
    }
    const state = d.paired ? 'paired' : 'unpaired';
    return {
      id: `ios:${d.udid}`,
      platform: 'ios',
      name: d.name || d.udid,
      model: d.model || d.productType || '',
      osVersion: d.iosVersion || '',
      connection: d.connection || 'usb',
      state,
      capabilities: computeIosCapabilities({ paired: d.paired, devMode }),
      meta: {
        udid: d.udid,
        devMode,
        ddi,
        paired: d.paired,
        tunnel: d.tunnel || 'userspace',
      },
    };
  }));

  pruneDisconnectedMirrors(devices);
  return devices;
}

async function deviceInfo(deviceId) {
  const udid = stripPrefix(deviceId);
  if (!udid) return makeError('INVALID_INPUT', 'Valid iOS deviceId is required.');

  const infoRes = await tool.runTool(['lockdown', 'info'], { udid, timeoutMs: 15000 });
  if (infoRes.code !== 0) return toolResultError(infoRes, 'Failed to read device info.');
  const rawInfo = tool.normalizeDeviceInfo(infoRes.data, udid);

  const [batRes, diskRes, devModeRes, mounterRes] = await Promise.all([
    tool.runTool(['lockdown', 'get', 'com.apple.mobile.battery'], { udid, timeoutMs: 8000 }),
    tool.runTool(['lockdown', 'get', 'com.apple.disk_usage'], { udid, timeoutMs: 8000 }),
    tool.runTool(['amfi', 'developer-mode-status'], { udid, json: false, timeoutMs: 8000 }),
    tool.runTool(['mounter', 'list'], { udid, timeoutMs: 8000 }),
  ]);

  let battery = rawInfo.battery;
  if (batRes.code === 0 && batRes.data) {
    battery = {
      capacity: Number(batRes.data.BatteryCurrentCapacity ?? battery.capacity ?? 0),
      charging: Boolean(batRes.data.BatteryIsCharging ?? battery.charging),
      externalConnected: Boolean(batRes.data.ExternalChargeCapable ?? battery.externalConnected),
    };
  }
  let storage = rawInfo.storage;
  if (diskRes.code === 0 && diskRes.data) {
    storage = {
      total: Number(diskRes.data.TotalDiskCapacity ?? storage.total ?? 0),
      available: Number(diskRes.data.TotalDataAvailable ?? storage.available ?? 0),
    };
  }
  let devMode = true;
  if (devModeRes.code === 0) {
    devMode = !/false|disabled|off/i.test(devModeRes.stdout);
  }
  let ddi = false;
  if (mounterRes.code === 0 && Array.isArray(mounterRes.data)) {
    ddi = mounterRes.data.some((img) => img && img.IsMounted !== false);
  }

  return {
    ok: true,
    info: {
      id: `ios:${udid}`,
      platform: 'ios',
      name: rawInfo.name || udid,
      model: rawInfo.model || rawInfo.productType || '',
      osVersion: rawInfo.iosVersion || '',
      build: rawInfo.build || '',
      connection: rawInfo.connection || 'usb',
      state: 'paired',
      battery,
      storage,
      capabilities: computeIosCapabilities({ paired: true, devMode }),
      android: null,
      ios: {
        udid,
        devMode,
        ddi,
        paired: true,
        tunnel: 'userspace',
      },
    },
  };
}

async function listDir(deviceId, target, remotePath) {
  const udid = stripPrefix(deviceId);
  const t = resolveTarget(target);
  const relPath = validateRelPath(remotePath, { allowEmpty: true });
  if (!udid || !t || relPath === null) {
    return makeError('PATH_DENIED', 'Valid iOS deviceId, target, and relative path required.');
  }
  if (t.media) {
    const afcRes = await tool.runAfcShell(udid, null, relPath, 20000);
    if (!afcRes.ok) {
      return makeError(afcRes.code || 'TOOL_ERROR', afcRes.error || 'Failed to list media directory.', { status: afcRes.status || 500 });
    }
    return { ok: true, path: relPath, entries: tool.parseAfcLsLong(afcRes.stdout) };
  }
  const resTool = await tool.runTool(
    ['developer', 'core-device', 'list-directory', t.domain, relPath, '--identifier', t.bundleId],
    { udid, timeoutMs: 20000 }
  );
  if (resTool.code !== 0) return toolResultError(resTool, 'Failed to list directory.');
  return { ok: true, path: relPath, entries: tool.normalizeEntries(resTool.data) };
}

async function statPath(deviceId, target, remotePath) {
  const udid = stripPrefix(deviceId);
  const t = resolveTarget(target);
  const relPath = validateRelPath(remotePath);
  if (!udid || !t || !relPath) {
    return makeError('PATH_DENIED', 'Valid iOS deviceId, target, and relative path required.');
  }
  if (t.media) {
    const parentDir = path.posix.dirname(relPath) === '.' ? '' : path.posix.dirname(relPath);
    const baseName = path.posix.basename(relPath);
    const afcRes = await tool.runAfcShell(udid, null, parentDir, 15000);
    if (!afcRes.ok) {
      return makeError(afcRes.code || 'TOOL_ERROR', afcRes.error || 'Failed to stat media file.', { status: afcRes.status || 500 });
    }
    const hit = tool.parseAfcLsLong(afcRes.stdout).find((e) => e.name === baseName);
    if (!hit) return makeError('NOT_FOUND', 'File not found.');
    return { ok: true, size: hit.size, mtime: hit.mtime, isDir: hit.isDir };
  }
  const resTool = await tool.runTool(
    ['developer', 'core-device', 'stat', t.domain, relPath, '--identifier', t.bundleId],
    { udid, timeoutMs: 15000 }
  );
  if (resTool.code !== 0) return toolResultError(resTool, 'Failed to stat file.');
  const d = resTool.data || {};
  const rawMtime = Number(d.mtime ?? d.MTime ?? d.st_mtime ?? 0);
  return {
    ok: true,
    size: Number(d.size ?? d.Size ?? d.st_size ?? 0),
    mtime: rawMtime > 0 && rawMtime < 1e11 ? rawMtime * 1000 : rawMtime,
    isDir: Boolean(d.isDir ?? (d.type === 'Directory')),
  };
}

async function previewPath(deviceId, target, remotePath) {
  const udid = stripPrefix(deviceId);
  const t = resolveTarget(target);
  const relPath = validateRelPath(remotePath);
  if (!udid || !t || !relPath) {
    return makeError('PATH_DENIED', 'Valid iOS deviceId, target, and relative path required.');
  }
  const session = createPreviewSession(path.posix.basename(relPath));
  const resTool = t.media
    ? await tool.runTool(['afc', 'pull', `/${relPath}`, session.localPath], { udid, json: false, timeoutMs: PREVIEW_TIMEOUT_MS })
    : await tool.runTool(['developer', 'core-device', 'read-file', t.domain, relPath, '--identifier', t.bundleId, '-o', session.localPath], { udid, json: false, timeoutMs: PREVIEW_TIMEOUT_MS });
  if (resTool.code !== 0) {
    fs.rmSync(session.sessionDir, { recursive: true, force: true });
    return toolResultError(resTool, 'Failed to read file for preview.');
  }
  return buildPreviewPayload(session);
}

async function pullPath(deviceId, target, remotePath, { localPath, onProgress, signal } = {}) {
  const udid = stripPrefix(deviceId);
  const t = resolveTarget(target);
  const relPath = validateRelPath(remotePath);
  if (!udid || !t || !relPath || !localPath) {
    return makeError('PATH_DENIED', 'Valid iOS deviceId, target, relative path, and localPath required.');
  }

  const argv = t.media
    ? ['afc', 'pull', `/${relPath}`, localPath]
    : ['developer', 'core-device', 'read-file', t.domain, relPath, '--identifier', t.bundleId, '-o', localPath];
  const timeoutMs = t.media ? PULL_TIMEOUT_MS : CONTAINER_PULL_TIMEOUT_MS;

  const { cancel, promise } = await tool.runToolWithProgress(argv, {
    udid,
    timeoutMs,
    onOutput: (chunk) => {
      if (onProgress) {
        const parsed = parseProgressChunk(chunk);
        if (parsed) onProgress(parsed.percent);
      }
    },
  });

  if (signal) {
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  }

  const resTool = await promise;
  if (resTool.cancelled) return makeError('PULL_CANCELLED', 'Pull cancelled.');
  if (resTool.code !== 0) return toolResultError(resTool, 'Failed to pull file.');
  return { ok: true, localPath };
}

async function pullFolder(deviceId, target, remotePath, { localDir, recursive = true, onProgress, signal } = {}) {
  const udid = stripPrefix(deviceId);
  const relPath = validateRelPath(remotePath, { allowEmpty: true });
  if (!udid || relPath === null || !localDir) {
    return makeError('PATH_DENIED', 'Valid iOS deviceId, relative path, and localDir required.');
  }
  const remoteTarget = relPath ? `/${relPath}` : '/DCIM';
  const argv = ['afc', 'pull', remoteTarget, localDir];
  if (recursive) argv.push('-r');

  const { cancel, promise } = await tool.runToolWithProgress(argv, {
    udid,
    timeoutMs: PULL_TIMEOUT_MS,
    onOutput: (chunk) => {
      if (onProgress) {
        const parsed = parseProgressChunk(chunk);
        if (parsed) onProgress(parsed.percent);
      }
    },
  });

  if (signal) {
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  }

  const resTool = await promise;
  if (resTool.cancelled) return makeError('PULL_CANCELLED', 'Pull cancelled.');
  if (resTool.code !== 0) return toolResultError(resTool, 'Failed to pull folder.');
  return { ok: true, localDir };
}

async function pushFiles(deviceId, target, dir, localPaths, { overwrite = false } = {}) {
  const udid = stripPrefix(deviceId);
  const t = resolveTarget(target);
  const targetDir = validateRelPath(dir, { allowEmpty: true });
  if (!udid || !t || targetDir === null || !Array.isArray(localPaths) || localPaths.length === 0) {
    return makeError('INVALID_INPUT', 'Valid iOS deviceId, target, path, and localPaths[] required.');
  }

  const results = [];
  let mediaExisting = null;
  if (t.media && !overwrite) {
    const lsRes = await tool.runAfcShell(udid, null, targetDir, 15000);
    if (lsRes.ok) mediaExisting = new Set(tool.parseAfcLsLong(lsRes.stdout).map((e) => e.name));
  }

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
    const remoteFile = targetDir ? `${targetDir}/${name}` : name;

    if (!overwrite) {
      if (t.media) {
        if (mediaExisting && mediaExisting.has(name)) {
          results.push({ localPath, name, status: 'skipped', bytes: localStat.size });
          continue;
        }
      } else {
        const statRes = await tool.runTool(
          ['developer', 'core-device', 'stat', t.domain, remoteFile, '--identifier', t.bundleId],
          { udid, timeoutMs: 15000 }
        );
        if (statRes.code === 0) {
          results.push({ localPath, name, status: 'skipped', bytes: localStat.size });
          continue;
        }
      }
    }

    const timeoutMs = Math.min(1800000, 30000 + Math.ceil(localStat.size / (1024 * 1024)) * 1000);
    const writeRes = t.media
      ? await tool.runTool(['afc', 'push', localPath, `/${remoteFile}`], { udid, json: false, timeoutMs })
      : await tool.runTool(['developer', 'core-device', 'write-file', t.domain, remoteFile, localPath, '--identifier', t.bundleId], { udid, json: false, timeoutMs });
    if (writeRes.code !== 0) {
      const errMsg = (writeRes.error && writeRes.error.message) || writeRes.stderr.trim() || 'Push failed.';
      results.push({ localPath, name, status: 'failed', bytes: 0, error: errMsg });
      continue;
    }

    let remoteSize = -1;
    let verifyOk = false;
    if (t.media) {
      const vRes = await tool.runAfcShell(udid, null, targetDir, 15000);
      if (vRes.ok) {
        const hit = tool.parseAfcLsLong(vRes.stdout).find((e) => e.name === name);
        if (hit) {
          verifyOk = true;
          remoteSize = hit.size;
        }
      }
    } else {
      const verifyRes = await tool.runTool(
        ['developer', 'core-device', 'stat', t.domain, remoteFile, '--identifier', t.bundleId],
        { udid, timeoutMs: 15000 }
      );
      if (verifyRes.code === 0 && verifyRes.data) {
        verifyOk = true;
        remoteSize = Number(verifyRes.data.size ?? verifyRes.data.Size ?? verifyRes.data.st_size ?? -1);
      }
    }
    if (!verifyOk || remoteSize !== localStat.size) {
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
  const udid = stripPrefix(deviceId);
  const t = resolveTarget(target);
  const relPath = validateRelPath(remotePath);
  if (!udid || !t || !relPath) {
    return makeError('PATH_DENIED', 'Valid iOS deviceId, target, and relative path required.');
  }
  const resTool = t.media
    ? await tool.runTool(['afc', 'rm', `/${relPath}`], { udid, json: false, timeoutMs: 20000 })
    : await tool.runTool(['developer', 'core-device', 'remove', t.domain, relPath, '--identifier', t.bundleId], { udid, json: false, timeoutMs: 20000 });
  if (resTool.code !== 0) return toolResultError(resTool, 'Failed to delete file.');
  return { ok: true };
}

async function listApps(deviceId) {
  const udid = stripPrefix(deviceId);
  if (!udid) return makeError('INVALID_INPUT', 'Valid iOS deviceId is required.');
  const resTool = await tool.runTool(['apps', 'list', '--type', 'Any'], { udid, timeoutMs: 30000 });
  if (resTool.code !== 0) return toolResultError(resTool, 'Failed to list apps.');
  return { ok: true, apps: tool.normalizeApps(resTool.data) };
}

async function installApp(deviceId, localPath) {
  const udid = stripPrefix(deviceId);
  const lp = String(localPath || '').trim();
  if (!udid) return makeError('INVALID_INPUT', 'Valid iOS deviceId is required.');
  if (!lp || !path.isAbsolute(lp) || !fs.existsSync(lp)) {
    return makeError('INVALID_INPUT', 'Choose an existing local .ipa or .app path.');
  }
  const resTool = await tool.runTool(['apps', 'install', lp], { udid, timeoutMs: 300000 });
  if (resTool.code !== 0) {
    if (resTool.error && resTool.error.code === 'SIGNING_REJECTED') {
      return makeError('SIGNING_REJECTED', resTool.error.message, {
        status: 400,
        hint: 'iOS requires a valid Development, Ad-Hoc, or Enterprise signature that includes this device.',
        output: (resTool.stderr || resTool.stdout || '').trim(),
      });
    }
    return toolResultError(resTool, 'App install failed.');
  }
  const appId = (resTool.data && (resTool.data.bundleId || resTool.data.CFBundleIdentifier)) || '';
  return { ok: true, appId };
}

async function launchApp(deviceId, appId) {
  const udid = stripPrefix(deviceId);
  const bundleId = String(appId || '').trim();
  if (!udid || !bundleId || !BUNDLE_ID_RE.test(bundleId)) {
    return makeError('INVALID_INPUT', 'Valid iOS deviceId and appId required.');
  }
  let resTool = await tool.runTool(['developer', 'core-device', 'launch-application', bundleId], { udid, timeoutMs: 20000 });
  if (resTool.code !== 0 && (!resTool.error || resTool.error.code === 'TOOL_ERROR')) {
    const fallback = await tool.runTool(['developer', 'dvt', 'launch', bundleId], { udid, timeoutMs: 20000 });
    if (fallback.code === 0) resTool = fallback;
  }
  if (resTool.code !== 0) return toolResultError(resTool, 'Failed to launch app.');
  const pid = (resTool.data && (resTool.data.pid || resTool.data.Pid)) || null;
  return { ok: true, pid };
}

async function terminateApp(deviceId, appId) {
  const udid = stripPrefix(deviceId);
  const bundleId = String(appId || '').trim();
  if (!udid || !bundleId || !BUNDLE_ID_RE.test(bundleId)) {
    return makeError('INVALID_INPUT', 'Valid iOS deviceId and appId required.');
  }
  const procRes = await tool.runTool(['developer', 'core-device', 'list-processes'], { udid, timeoutMs: 15000 });
  if (procRes.code !== 0) return toolResultError(procRes, 'Failed to list running processes.');
  const procs = tool.normalizeProcesses(procRes.data);
  const match = procs.find((p) => p.bundleId === bundleId || p.executable.includes(bundleId));
  if (!match) return { ok: true, pid: null, note: 'Process not running' };
  const sigRes = await tool.runTool(['developer', 'core-device', 'send-signal-to-process', String(match.pid), '15'], { udid, json: false });
  if (sigRes.code !== 0) return toolResultError(sigRes, 'Failed to terminate app.');
  return { ok: true, pid: match.pid };
}

async function uninstallApp(deviceId, appId) {
  const udid = stripPrefix(deviceId);
  const bundleId = String(appId || '').trim();
  if (!udid || !bundleId || !BUNDLE_ID_RE.test(bundleId)) {
    return makeError('INVALID_INPUT', 'Valid iOS deviceId and appId required.');
  }
  const resTool = await tool.runTool(['apps', 'uninstall', bundleId], { udid, json: false, timeoutMs: 60000 });
  if (resTool.code !== 0) return toolResultError(resTool, 'Failed to uninstall app.');
  return { ok: true };
}

async function screenshot(deviceId, localPath) {
  const udid = stripPrefix(deviceId);
  if (!udid || !localPath) return makeError('INVALID_INPUT', 'Valid iOS deviceId and localPath required.');
  let resTool = await tool.runTool(['developer', 'core-device', 'screen-capture', 'screenshot', localPath], { udid, json: false, timeoutMs: 30000 });
  if (resTool.code !== 0 && (!resTool.error || resTool.error.code === 'TOOL_ERROR')) {
    const fallback = await tool.runTool(['developer', 'dvt', 'screenshot', localPath], { udid, json: false, timeoutMs: 30000 });
    if (fallback.code === 0) resTool = fallback;
  }
  if (resTool.code !== 0) return toolResultError(resTool, 'Failed to capture screenshot.');
  return { ok: true, localPath };
}

async function reboot(deviceId) {
  const udid = stripPrefix(deviceId);
  if (!udid) return makeError('INVALID_INPUT', 'Valid iOS deviceId is required.');
  const resTool = await tool.runTool(['diagnostics', 'restart', '--reconnect'], { udid, json: false, timeoutMs: 60000 });
  if (resTool.code !== 0) return toolResultError(resTool, 'Failed to reboot device.');
  return { ok: true };
}

async function getMirrorCapability(udid, { bypassCache = false } = {}) {
  const cached = mirrorCapCache.get(udid);
  if (!bypassCache && cached && Date.now() - cached.at < MIRROR_CAP_TTL_MS) {
    return cached.value;
  }

  const infoRes = await tool.runTool(['lockdown', 'info'], { udid, timeoutMs: 12000 });
  if (infoRes.code !== 0) return { errorResult: infoRes };

  const info = tool.normalizeDeviceInfo(infoRes.data, udid);
  const iosVersion = info.iosVersion || '';
  const major = parseInt(String(iosVersion).split('.')[0], 10) || 0;

  let supportedFeatures = 0;
  const mediaRes = await tool.runTool(['developer', 'core-device', 'display', 'get-media-support-info'], { udid, timeoutMs: 10000 });
  if (mediaRes.code === 0 && mediaRes.data && typeof mediaRes.data === 'object') {
    supportedFeatures = Number(mediaRes.data.supportedFeatures ?? mediaRes.data.SupportedFeatures ?? 0) || 0;
  }

  const supported = major >= 27 && supportedFeatures !== 0;
  let reason = '';
  if (!supported) {
    if (major < 27) {
      reason = `Live mirroring needs iOS/iPadOS 27+. This device runs ${iosVersion || 'an older version'}.`;
    } else {
      reason = 'Device reported supportedFeatures: 0 (live video streaming unsupported).';
    }
  }

  const value = { ok: true, supported, iosVersion, reason };
  mirrorCapCache.set(udid, { at: Date.now(), value });
  return value;
}

async function action(deviceId, act, args = {}) {
  const udid = stripPrefix(deviceId);
  if (!udid) return makeError('INVALID_INPUT', 'Valid iOS deviceId is required.');

  if (act === 'pair') {
    const resTool = await tool.runTool(['lockdown', 'pair'], { udid, json: false, timeoutMs: 30000 });
    if (resTool.code !== 0) return toolResultError(resTool, 'Pairing failed. Unlock the device and tap Trust.');
    return { ok: true };
  }
  if (act === 'wifi') {
    const state = args.state === 'on' || args.state === 'off' ? args.state : null;
    if (!state) return makeError('INVALID_INPUT', 'state (on|off) is required.');
    const resTool = await tool.runTool(['lockdown', 'wifi-connections', state], { udid, json: false });
    if (resTool.code !== 0) return toolResultError(resTool, 'Failed to toggle Wi-Fi connections.');
    return { ok: true, state };
  }
  if (act === 'devmode.reveal') {
    const resTool = await tool.runTool(['amfi', 'reveal-developer-mode'], { udid, json: false });
    if (resTool.code !== 0) return toolResultError(resTool, 'Failed to reveal Developer Mode.');
    return { ok: true };
  }
  if (act === 'ddi.mount') {
    const resTool = await tool.runTool(['mounter', 'auto-mount'], { udid, json: false, timeoutMs: 60000 });
    if (resTool.code !== 0) return toolResultError(resTool, 'Failed to mount Developer Disk Image.');
    return { ok: true, mountedAt: new Date().toISOString() };
  }
  if (act === 'crashLogs.list') {
    const resTool = await tool.runTool(['developer', 'core-device', 'list-directory', 'systemCrashLogs', ''], { udid, timeoutMs: 20000 });
    if (resTool.code !== 0) return toolResultError(resTool, 'Failed to list crash logs.');
    return { ok: true, entries: tool.normalizeEntries(resTool.data) };
  }
  if (act === 'crashLogs.pull') {
    const name = validateRelPath(args.name);
    if (!name || !args.localPath) return makeError('PATH_DENIED', 'Valid crash log name and localPath required.');
    const resTool = await tool.runTool(['developer', 'core-device', 'read-file', 'systemCrashLogs', name, '-o', args.localPath], { udid, json: false, timeoutMs: 60000 });
    if (resTool.code !== 0) return toolResultError(resTool, 'Failed to pull crash log.');
    return { ok: true, localPath: args.localPath };
  }
  if (act === 'mirror.capability') {
    const cap = await getMirrorCapability(udid);
    if (cap.errorResult) return toolResultError(cap.errorResult, 'Failed to check mirror capability.');
    return cap;
  }
  if (act === 'mirror.status') {
    const sess = mirrorSessions.get(udid);
    return {
      ok: true,
      running: Boolean(sess),
      url: sess ? sess.url : null,
      port: sess ? sess.port : null,
    };
  }
  if (act === 'mirror.stop') {
    stopMirrorSession(udid);
    return { ok: true };
  }
  if (act === 'mirror.start') {
    const existing = mirrorSessions.get(udid);
    if (existing) {
      return { ok: true, url: existing.url, port: existing.port };
    }
    const cap = await getMirrorCapability(udid);
    if (cap.errorResult) return toolResultError(cap.errorResult, 'Failed to check mirror capability.');
    if (!cap.supported) {
      return makeError('MIRROR_UNSUPPORTED', cap.reason || 'Live mirroring requires iOS/iPadOS 27+.', { status: 409 });
    }
    const port = await tool.findFreePort(8100, 8199);
    if (!port) {
      return makeError('PORT_UNAVAILABLE', 'No free port in 8100-8199 for mirror server.', { status: 503 });
    }
    const password = crypto.randomBytes(12).toString('hex');
    let child;
    try {
      child = await tool.spawnTool(
        ['developer', 'core-device', 'display', 'serve-web', '--http-port', String(port), '--bind', '127.0.0.1', '--password', password],
        { udid }
      );
    } catch (err) {
      return makeError(err.code === 'TOOL_MISSING' ? 'TOOL_MISSING' : 'TOOL_ERROR', String(err.message || err));
    }

    const startTimeoutMs = Number(process.env.IOS_MIRROR_START_TIMEOUT_MS || 15000);
    const started = await new Promise((resolve) => {
      let settled = false;
      let outBuf = '';
      const finish = (ok, errObj) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok, errObj });
      };
      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        finish(false, makeError('MIRROR_START_TIMEOUT', 'Timed out waiting for mirror server to start.', { status: 504 }));
      }, startTimeoutMs);

      const onData = (chunk) => {
        outBuf += chunk.toString();
        if (/127\.0\.0\.1|Listening|Serving|Uvicorn running|http:\/\//i.test(outBuf)) {
          finish(true);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', (err) => {
        finish(false, makeError('TOOL_ERROR', String(err.message || err)));
      });
      child.on('close', (code) => {
        mirrorSessions.delete(udid);
        finish(false, makeError('MIRROR_EXITED', outBuf.trim() || `Mirror server exited with code ${code}`, { status: 500 }));
      });
    });

    if (!started.ok) return started.errObj;
    const urlStr = `http://127.0.0.1:${port}/?password=${encodeURIComponent(password)}`;
    mirrorSessions.set(udid, { udid, child, port, password, url: urlStr });
    return { ok: true, url: urlStr, port };
  }

  return makeError('NOT_FOUND', `Unknown iOS action: ${act}`);
}

module.exports = {
  platform: 'ios',
  init: tool.resolveTool,
  setupStatus: tool.getSetupStatus,
  startInstall: tool.startInstall,
  addSetupClient: tool.addSetupClient,
  probe: async () => {
    const resolved = await tool.resolveTool();
    if (!resolved.ready) return { ok: false, code: 'TOOL_MISSING', missing: ['pymobiledevice3'] };
    return tool.probeContract(resolved.path);
  },
  listDevices,
  deviceInfo,
  startLogs: (deviceId, filters = {}) => {
    const udid = stripPrefix(deviceId);
    if (!udid) return Promise.resolve(makeError('INVALID_INPUT', 'Valid iOS deviceId is required.'));
    return syslog.start(Object.assign({}, filters, { udid }));
  },
  stopLogs: syslog.stop,
  clearLogs: syslog.clear,
  addLogClient: syslog.addClient,
  logState: syslog.getState,
  setLogBroadcaster: syslog.setBroadcaster,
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
  cleanupAllMirrors,
};
