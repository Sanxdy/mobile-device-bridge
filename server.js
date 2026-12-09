'use strict';

const crypto = require('crypto');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const core = require('./lib/core.cjs');
const devices = require('./lib/devices.cjs');
const android = require('./lib/android.cjs');
const ios = require('./lib/ios.cjs');
const ws = require('./lib/ws.cjs');
const { getPreviewDir } = require('./lib/paths.cjs');
const { makeError } = require('./lib/errors.cjs');

const PORT = parseInt(process.env.UDV_TEST_PORT || process.env.PORT || '7800', 10);
const IS_MOCK = process.env.UDV_MOCK === '1';
const mockData = IS_MOCK ? require('./tests/fixtures/mock-data.cjs') : null;
const SAVE_DIALOG_BIN = process.env.SAVE_DIALOG_BIN || '/usr/bin/osascript';
const FILENAME_RE = /^[A-Za-z0-9._ -]+$/;

const APP_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || '2.0.0';
  } catch {
    return '2.0.0';
  }
})();

const sseHub = core.createSseHub();
android.setLogBroadcaster((event, data) => sseHub.broadcast(event, data));
ios.setLogBroadcaster((event, data) => sseHub.broadcast(event, data));

let activeLogPlatform = null;
let activeLogDeviceId = null;
const mockLogState = {
  running: false,
  deviceId: null,
  filters: null,
  startedAt: null,
  buffer: [],
};
const mockAndroidMirrors = new Map();

function sendResult(res, result) {
  if (!result || result.ok === false) {
    const status = (result && result.status) || 500;
    const code = (result && result.code) || 'TOOL_ERROR';
    const error = (result && result.error) || 'Operation failed.';
    const extra = {};
    if (result && result.hint) extra.hint = result.hint;
    if (result && result.output) extra.output = result.output;
    return core.sendError(res, status, code, error, extra);
  }
  return core.sendJson(res, 200, result);
}

function sanitizeFilename(raw) {
  const name = String(raw || '').trim();
  if (!name || !FILENAME_RE.test(name)) return null;
  return name === '.' || name === '..' ? null : name;
}

function showSaveDialog(filename) {
  const safe = sanitizeFilename(filename);
  if (!safe) {
    return Promise.resolve({ ok: false, error: 'Invalid filename. Use letters, digits, dots, dashes, spaces.' });
  }
  if (process.platform !== 'darwin' && !process.env.SAVE_DIALOG_BIN) {
    return Promise.resolve({ ok: false, error: 'Save dialog requires desktop app on this platform.' });
  }
  const script = `set d to choose file name with prompt "Save file" default name "${safe}"`;
  return new Promise((resolve) => {
    const child = spawn(SAVE_DIALOG_BIN, ['-e', script, '-e', 'POSIX path of d'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => resolve({ ok: false, error: String(err.message || err) }));
    child.on('close', (code) => {
      if (code === 0) {
        const p = stdout.trim();
        if (p) return resolve({ ok: true, path: p });
        return resolve({ ok: false, error: 'Save dialog returned no path.' });
      }
      if (/User canceled/i.test(stderr)) return resolve({ ok: false, canceled: true });
      resolve({ ok: false, error: stderr.trim() || `osascript exited with code ${code}` });
    });
  });
}

function resolveOrError(res, deviceId, expectedPlatform) {
  const resolved = devices.resolveDevice(deviceId);
  if (!resolved) {
    core.sendError(res, 400, 'INVALID_INPUT', 'Valid deviceId (platform:id) is required.');
    return null;
  }
  if (expectedPlatform && resolved.platform !== expectedPlatform) {
    core.sendError(res, 400, 'INVALID_INPUT', `Expected ${expectedPlatform} deviceId.`);
    return null;
  }
  return resolved;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  try {
    // --- Static ---
    if (core.serveStatic(req, res, url, __dirname)) return;

    // --- 8.1 Health & Setup ---
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return core.sendJson(res, 200, { ok: true, version: APP_VERSION, app: 'mobile-device-bridge' });
    }

    if (req.method === 'GET' && url.pathname === '/api/setup/status') {
      if (IS_MOCK) return core.sendJson(res, 200, mockData.MOCK_SETUP);
      const [androidStatus, iosStatus] = await Promise.all([
        android.setupStatus(),
        ios.setupStatus(),
      ]);
      return core.sendJson(res, 200, { ok: true, android: androidStatus, ios: iosStatus });
    }

    if (req.method === 'POST' && url.pathname === '/api/setup/install') {
      const body = await core.readBody(req);
      const platform = String(body.platform || '').trim();
      const adapter = devices.getAdapter(platform);
      if (!adapter) {
        return core.sendError(res, 400, 'INVALID_INPUT', 'platform must be "android" or "ios".');
      }
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, started: true, alreadyRunning: false });
      const result = adapter.startInstall();
      return core.sendJson(res, 200, { ok: true, started: result.started, alreadyRunning: result.alreadyRunning });
    }

    if (req.method === 'GET' && url.pathname === '/api/setup/stream') {
      const platform = String(url.searchParams.get('platform') || '').trim();
      const adapter = devices.getAdapter(platform);
      if (!adapter) {
        return core.sendError(res, 400, 'INVALID_INPUT', 'Valid platform query param (android|ios) is required.');
      }
      if (IS_MOCK) {
        return sseHub.addClient(req, res, (send) => {
          send('stage', { stage: 'ready' });
          send('done', { ok: true });
        });
      }
      return adapter.addSetupClient(req, res);
    }

    if (req.method === 'GET' && url.pathname === '/api/setup/probe') {
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, missing: [] });
      const [aProbe, iProbe] = await Promise.all([android.probe(), ios.probe()]);
      const missing = [];
      if (!aProbe.ok) missing.push(...(aProbe.missing || ['adb']));
      if (!iProbe.ok) missing.push(...(iProbe.missing || ['pymobiledevice3']));
      const ok = missing.length === 0;
      return core.sendJson(res, ok ? 200 : 503, { ok, missing });
    }

    // --- 8.2 Devices ---
    if (req.method === 'GET' && url.pathname === '/api/devices') {
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, devices: mockData.MOCK_DEVICES, warnings: [] });
      const out = await devices.listDevices();
      return core.sendJson(res, 200, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/devices/refresh') {
      const body = await core.readBody(req);
      const platform = body.platform ? String(body.platform).trim() : undefined;
      if (platform && platform !== 'android' && platform !== 'ios') {
        return core.sendError(res, 400, 'INVALID_INPUT', 'platform must be "android" or "ios".');
      }
      if (IS_MOCK) {
        const list = platform ? mockData.MOCK_DEVICES.filter((d) => d.platform === platform) : mockData.MOCK_DEVICES;
        return core.sendJson(res, 200, { ok: true, devices: list, warnings: [] });
      }
      const out = await devices.listDevices({ platform });
      return core.sendJson(res, 200, out);
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/devices/')) {
      const deviceId = decodeURIComponent(url.pathname.slice('/api/devices/'.length));
      if (IS_MOCK) {
        const hit = mockData.MOCK_DEVICES.find((d) => d.id === deviceId);
        if (!hit) return core.sendError(res, 404, 'NO_DEVICE', 'Device not found.');
        return core.sendJson(res, 200, { ok: true, device: hit });
      }
      const out = await devices.getDevice(deviceId);
      return sendResult(res, out);
    }

    // --- 8.3 Logs ---
    if (req.method === 'POST' && url.pathname === '/api/logs/start') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      const filters = body.filters && typeof body.filters === 'object' ? body.filters : {};

      if (IS_MOCK) {
        if (activeLogDeviceId && activeLogDeviceId !== resolved.deviceId) {
          mockLogState.buffer = [];
          sseHub.broadcast('cleared', {});
        }
        activeLogPlatform = resolved.platform;
        activeLogDeviceId = resolved.deviceId;
        mockLogState.running = true;
        mockLogState.deviceId = resolved.deviceId;
        mockLogState.filters = filters;
        mockLogState.startedAt = Date.now();
        sseHub.broadcast('status', { state: 'started', filters });
        const sample = resolved.platform === 'android'
          ? { t: '12-02 16:30:00.000  1000  1000 I Unity   : Mock Android Unity log', level: 'Info', tag: 'Unity', message: 'Mock Android Unity log' }
          : { t: '{"process":"UnityApp","message":"Mock iOS Unity log"}', ts: new Date().toISOString(), process: 'UnityApp', level: 'Default', message: 'Mock iOS Unity log' };
        mockLogState.buffer.push(sample);
        sseHub.broadcast('line', sample);
        return core.sendJson(res, 200, { ok: true, running: true, filters });
      }

      if (activeLogDeviceId && activeLogDeviceId !== resolved.deviceId) {
        devices.clearAllLogs();
      }
      await devices.stopAllLogs();
      activeLogPlatform = resolved.platform;
      activeLogDeviceId = resolved.deviceId;
      const out = await resolved.adapter.startLogs(resolved.deviceId, filters);
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/logs/stop') {
      if (IS_MOCK) {
        mockLogState.running = false;
        sseHub.broadcast('status', { state: 'stopped', code: 0 });
        return core.sendJson(res, 200, { ok: true, running: false });
      }
      await devices.stopAllLogs();
      return core.sendJson(res, 200, { ok: true, running: false });
    }

    if (req.method === 'POST' && url.pathname === '/api/logs/clear') {
      if (IS_MOCK) {
        mockLogState.buffer = [];
        sseHub.broadcast('cleared', {});
        return core.sendJson(res, 200, { ok: true });
      }
      devices.clearAllLogs();
      return core.sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && url.pathname === '/api/logs/stream') {
      return sseHub.addClient(req, res, (send) => {
        if (IS_MOCK) {
          send('init', {
            running: mockLogState.running,
            filters: mockLogState.filters,
            lineCount: mockLogState.buffer.length,
            startedAt: mockLogState.startedAt,
            platform: activeLogPlatform,
          });
          if (mockLogState.buffer.length) send('backlog', mockLogState.buffer);
          return;
        }
        const activeAdapter = activeLogPlatform ? devices.getAdapter(activeLogPlatform) : null;
        const st = activeAdapter ? activeAdapter.logState() : { running: false, filters: null, lineCount: 0, startedAt: null, buffer: [], platform: null };
        send('init', {
          running: st.running,
          filters: st.filters,
          lineCount: st.lineCount,
          startedAt: st.startedAt,
          platform: st.platform,
        });
        if (st.buffer && st.buffer.length) send('backlog', st.buffer);
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/logs/save-dialog') {
      const body = await core.readBody(req);
      const filename = String(body.filename || '').trim();
      if (!filename || filename.length > 255) {
        return core.sendError(res, 400, 'INVALID_INPUT', 'Invalid filename. Enter 1 to 255 characters.');
      }
      const result = await showSaveDialog(filename);
      return core.sendJson(res, result.ok ? 200 : 400, result.ok
        ? { ok: true, path: result.path }
        : { ok: false, canceled: !!result.canceled, error: result.error });
    }

    if (req.method === 'POST' && url.pathname === '/api/logs/save') {
      const body = await core.readBody(req, 110 * 1024 * 1024);
      const p = String(body.path || '').trim();
      const content = body.content;
      if (!p || p.includes('..') || !path.isAbsolute(p)) {
        return core.sendError(res, 400, 'PATH_DENIED', 'Invalid path. Use an absolute path.');
      }
      if (typeof content !== 'string' || content.length > 100 * 1024 * 1024) {
        return core.sendError(res, 400, 'INVALID_INPUT', 'Invalid content. Send text up to 100 MB.');
      }
      const dir = path.dirname(p);
      let dirOk = false;
      try { dirOk = fs.statSync(dir).isDirectory(); } catch { dirOk = false; }
      if (!dirOk) return core.sendError(res, 400, 'PATH_DENIED', 'Target folder not found.');
      if (/^\/(etc|usr|System|private\/etc)\//.test(p)) {
        return core.sendError(res, 400, 'PATH_DENIED', 'Refusing to write to a system path.');
      }
      const name = path.basename(p);
      if (!FILENAME_RE.test(name)) {
        return core.sendError(res, 400, 'PATH_DENIED', 'Invalid file name.');
      }
      fs.writeFileSync(p, content);
      return core.sendJson(res, 200, { ok: true, path: p, bytes: Buffer.byteLength(content, 'utf8') });
    }

    // --- 8.4 Apps ---
    if (req.method === 'GET' && url.pathname === '/api/apps') {
      const resolved = resolveOrError(res, url.searchParams.get('deviceId'));
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, apps: mockData.MOCK_APPS[resolved.platform] || [] });
      const out = await resolved.adapter.listApps(resolved.deviceId);
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/apps/launch') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, pid: 1234 });
      const out = await resolved.adapter.launchApp(resolved.deviceId, body.appId);
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/apps/terminate') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, pid: 1234 });
      const out = await resolved.adapter.terminateApp(resolved.deviceId, body.appId);
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/apps/install') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, appId: 'com.sanxdy.mockapp' });
      const out = await resolved.adapter.installApp(resolved.deviceId, body.localPath);
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/apps/uninstall') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true });
      const out = await resolved.adapter.uninstallApp(resolved.deviceId, body.appId);
      return sendResult(res, out);
    }

    // --- 8.5 Files ---
    if (req.method === 'POST' && url.pathname === '/api/files/list') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, path: body.path || '', entries: mockData.MOCK_FILES });
      const out = await resolved.adapter.listDir(resolved.deviceId, body.target, body.path);
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/files/stat') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, size: 256, mtime: 1764650000000, isDir: false });
      const out = await resolved.adapter.statPath(resolved.deviceId, body.target, body.path);
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/files/preview') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      if (IS_MOCK) {
        const session = core.createPreviewSession(path.posix.basename(String(body.path || 'player.log')));
        fs.writeFileSync(session.localPath, 'Mock preview content\n');
        const payload = await core.buildPreviewPayload(session);
        return core.sendJson(res, 200, payload);
      }
      const out = await resolved.adapter.previewPath(resolved.deviceId, body.target, body.path);
      return sendResult(res, out);
    }

    if (req.method === 'GET' && url.pathname === '/api/preview-file') {
      return core.handlePreviewFile(req, res, url);
    }

    if (req.method === 'POST' && url.pathname === '/api/files/pull') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      const remotePath = String(body.path || '').trim();
      if (!remotePath) return core.sendError(res, 400, 'PATH_DENIED', 'path is required.');

      const session = core.createPullSession(path.posix.basename(remotePath));
      const ac = new AbortController();
      const job = core.createPullJob({
        pullId: session.pullId,
        deviceId: resolved.deviceId,
        platform: resolved.platform,
        localPath: session.localPath,
        name: session.name,
        sessionDir: session.sessionDir,
      });
      job.cancel = () => ac.abort();

      if (IS_MOCK) {
        fs.writeFileSync(session.localPath, `Mock pulled content for ${remotePath}\n`);
        const st = fs.statSync(session.localPath);
        job.bytes = st.size;
        job.total = st.size;
        job.percent = 100;
        job.state = 'done';
        sseHub.broadcast('pull-progress', { pullId: job.pullId, percent: 100, bytes: job.bytes, total: job.total });
        return core.sendJson(res, 200, { ok: true, pullId: session.pullId, name: session.name, localPath: session.localPath, state: 'running' });
      }

      resolved.adapter.pullPath(resolved.deviceId, body.target, remotePath, {
        localPath: session.localPath,
        signal: ac.signal,
        onProgress: (percent) => {
          if (percent !== job.percent) {
            job.percent = percent;
            sseHub.broadcast('pull-progress', { pullId: job.pullId, percent: job.percent, bytes: job.bytes, total: job.total });
          }
        },
      }).then((out) => {
        if (job.state === 'cancelled' || (out && out.code === 'PULL_CANCELLED')) {
          fs.rmSync(session.sessionDir, { recursive: true, force: true });
          job.state = 'cancelled';
          job.code = 'PULL_CANCELLED';
          job.error = 'Pull cancelled.';
          return;
        }
        if (!out || out.ok === false) {
          fs.rmSync(session.sessionDir, { recursive: true, force: true });
          job.state = 'error';
          job.code = (out && out.code) || 'TOOL_ERROR';
          job.error = (out && out.error) || 'Failed to pull file.';
          return;
        }
        try {
          const st = fs.statSync(session.localPath);
          job.bytes = st.size;
          job.total = st.size;
        } catch { /* ignore */ }
        job.percent = 100;
        job.state = 'done';
        sseHub.broadcast('pull-progress', { pullId: job.pullId, percent: 100, bytes: job.bytes, total: job.total });
      }).catch((err) => {
        job.state = 'error';
        job.code = 'INTERNAL_ERROR';
        job.error = String(err.message || err);
      });

      return core.sendJson(res, 200, {
        ok: true,
        pullId: session.pullId,
        name: session.name,
        localPath: session.localPath,
        state: 'running',
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/files/pull-folder') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      const localDir = String(body.localDir || '').trim();
      if (!localDir || !path.isAbsolute(localDir)) {
        return core.sendError(res, 400, 'PATH_DENIED', 'Absolute localDir is required.');
      }
      let dirOk = false;
      try { dirOk = fs.statSync(localDir).isDirectory(); } catch { dirOk = false; }
      if (!dirOk) return core.sendError(res, 400, 'PATH_DENIED', 'Destination folder not found.');

      const space = core.checkDiskSpace(localDir);
      if (!space.ok) {
        return core.sendError(res, 507, 'PULL_DISK_FULL', 'Not enough free disk space in destination folder.');
      }

      const pullId = `pull-${crypto.randomBytes(6).toString('hex')}`;
      const ac = new AbortController();
      const job = core.createPullJob({
        pullId,
        deviceId: resolved.deviceId,
        platform: resolved.platform,
        localPath: localDir,
        name: path.posix.basename(String(body.path || 'folder')) || 'folder',
        sessionDir: null,
      });
      job.cancel = () => ac.abort();

      if (IS_MOCK) {
        job.percent = 100;
        job.state = 'done';
        sseHub.broadcast('pull-progress', { pullId: job.pullId, percent: 100, bytes: 0, total: 0 });
        return core.sendJson(res, 200, { ok: true, pullId });
      }

      resolved.adapter.pullFolder(resolved.deviceId, body.target, body.path, {
        localDir,
        recursive: body.recursive !== false,
        signal: ac.signal,
        onProgress: (percent) => {
          if (percent !== job.percent) {
            job.percent = percent;
            sseHub.broadcast('pull-progress', { pullId: job.pullId, percent: job.percent, bytes: job.bytes, total: job.total });
          }
        },
      }).then((out) => {
        if (job.state === 'cancelled' || (out && out.code === 'PULL_CANCELLED')) {
          job.state = 'cancelled';
          job.code = 'PULL_CANCELLED';
          job.error = 'Pull cancelled.';
          return;
        }
        if (!out || out.ok === false) {
          job.state = 'error';
          job.code = (out && out.code) || 'TOOL_ERROR';
          job.error = (out && out.error) || 'Failed to pull folder.';
          return;
        }
        job.percent = 100;
        job.state = 'done';
        sseHub.broadcast('pull-progress', { pullId: job.pullId, percent: 100, bytes: job.bytes, total: job.total });
      }).catch((err) => {
        job.state = 'error';
        job.code = 'INTERNAL_ERROR';
        job.error = String(err.message || err);
      });

      return core.sendJson(res, 200, { ok: true, pullId });
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/files/pull/')) {
      const pullId = url.pathname.slice('/api/files/pull/'.length);
      if (!/^pull-[A-Za-z0-9_-]+$/.test(pullId)) {
        return core.sendError(res, 400, 'PATH_DENIED', 'Invalid pullId.');
      }
      const job = core.getPullJob(pullId);
      if (!job) return core.sendError(res, 404, 'NOT_FOUND', 'Pull job not found.');
      return core.sendJson(res, 200, core.serializePullJob(job));
    }

    if (req.method === 'POST' && /^\/api\/files\/pull\/pull-[A-Za-z0-9_-]+\/cancel$/.test(url.pathname)) {
      const pullId = url.pathname.split('/')[4];
      const job = core.getPullJob(pullId);
      if (!job) return core.sendError(res, 404, 'NOT_FOUND', 'Pull job not found.');
      if (job.state === 'cancelled') {
        return core.sendError(res, 409, 'PULL_CANCELLED', 'Pull job already cancelled.');
      }
      job.state = 'cancelled';
      job.code = 'PULL_CANCELLED';
      job.error = 'Pull cancelled.';
      if (typeof job.cancel === 'function') job.cancel();
      return core.sendJson(res, 200, { ok: true, pullId, state: 'cancelled' });
    }

    if (req.method === 'POST' && url.pathname === '/api/files/push') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      const localPaths = Array.isArray(body.localPaths) ? body.localPaths : (body.localPath ? [body.localPath] : []);
      if (IS_MOCK) {
        const results = localPaths.map((lp) => ({ localPath: lp, name: path.basename(lp), status: 'pushed', bytes: 128 }));
        return core.sendJson(res, 200, { ok: true, results });
      }
      const out = await resolved.adapter.pushFiles(resolved.deviceId, body.target, body.path, localPaths, {
        overwrite: body.overwrite === true || body.overwrite === 'yes',
      });
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/files/delete') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true });
      const out = await resolved.adapter.deletePath(resolved.deviceId, body.target, body.path);
      return sendResult(res, out);
    }

    if (req.method === 'GET' && url.pathname === '/api/download') {
      return core.handleDownload(req, res, url);
    }

    // --- 8.6 Device (cross-platform) ---
    if (req.method === 'GET' && url.pathname === '/api/device/info') {
      const resolved = resolveOrError(res, url.searchParams.get('deviceId'));
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, mockData.getMockInfo(resolved.deviceId));
      const out = await resolved.adapter.deviceInfo(resolved.deviceId);
      return sendResult(res, out);
    }

    if (req.method === 'GET' && url.pathname === '/api/device/capabilities') {
      const resolved = resolveOrError(res, url.searchParams.get('deviceId'));
      if (!resolved) return;
      if (IS_MOCK) {
        const dev = mockData.MOCK_DEVICES.find((d) => d.id === resolved.deviceId) || mockData.MOCK_DEVICES[0];
        return core.sendJson(res, 200, { ok: true, capabilities: dev.capabilities, reasons: {} });
      }
      const out = await devices.getCapabilities(resolved.deviceId);
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/device/screenshot') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      const filename = `${resolved.platform}-screenshot-${Date.now()}.png`;
      const session = core.createPreviewSession(filename);
      if (IS_MOCK) {
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
        fs.writeFileSync(session.localPath, png);
        return core.sendJson(res, 200, { ok: true, previewId: session.previewId, name: session.name, url: session.url });
      }
      const out = await resolved.adapter.screenshot(resolved.deviceId, session.localPath);
      if (!out || out.ok === false) {
        fs.rmSync(session.sessionDir, { recursive: true, force: true });
        return sendResult(res, out);
      }
      return core.sendJson(res, 200, { ok: true, previewId: session.previewId, name: session.name, url: session.url });
    }

    if (req.method === 'POST' && url.pathname === '/api/device/screenshot/save') {
      const body = await core.readBody(req);
      const previewId = String(body.previewId || '').trim();
      if (!/^prev-[A-Za-z0-9_-]+$/.test(previewId)) {
        return core.sendError(res, 400, 'PATH_DENIED', 'Invalid previewId.');
      }
      const prevDir = path.join(getPreviewDir(), previewId);
      if (!fs.existsSync(prevDir)) return core.sendError(res, 404, 'NOT_FOUND', 'Screenshot not found in cache.');
      const files = fs.readdirSync(prevDir);
      if (!files.length) return core.sendError(res, 404, 'NOT_FOUND', 'Screenshot file missing.');
      const sourcePath = path.join(prevDir, files[0]);

      let destPath = String(body.path || '').trim();
      if (!destPath) {
        const dlg = await showSaveDialog(files[0]);
        if (!dlg.ok) {
          return core.sendJson(res, 400, { ok: false, canceled: !!dlg.canceled, error: dlg.error });
        }
        destPath = dlg.path;
      }
      if (!path.isAbsolute(destPath) || destPath.includes('..')) {
        return core.sendError(res, 400, 'PATH_DENIED', 'Invalid destination path.');
      }
      fs.copyFileSync(sourcePath, destPath);
      return core.sendJson(res, 200, { ok: true, path: destPath });
    }

    if (req.method === 'POST' && url.pathname === '/api/device/reboot') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId);
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true });
      const out = await resolved.adapter.reboot(resolved.deviceId);
      return sendResult(res, out);
    }

    // --- 8.7 Android-only ---
    if (req.method === 'POST' && url.pathname === '/api/adb/restart') {
      const out = await android.action('android:server', 'adb.restart');
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/adb/kill') {
      const out = await android.action('android:server', 'adb.kill');
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/adb/connect') {
      const body = await core.readBody(req);
      const out = await android.action('android:server', 'connect', { host: body.host });
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/adb/pair') {
      const body = await core.readBody(req);
      const out = await android.action('android:server', 'pair', { host: body.host, code: body.code });
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/adb/tcpip') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId, 'android');
      if (!resolved) return;
      const out = await android.action(resolved.deviceId, 'tcpip', { port: body.port });
      return sendResult(res, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/adb/disconnect') {
      const body = await core.readBody(req);
      const out = await android.action('android:server', 'disconnect', { host: body.host });
      return sendResult(res, out);
    }

    // --- 8.8 iOS-only ---
    if (req.method === 'POST' && url.pathname === '/api/ios/pair') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId, 'ios');
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true });
      return sendResult(res, await ios.action(resolved.deviceId, 'pair'));
    }

    if (req.method === 'POST' && url.pathname === '/api/ios/wifi') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId, 'ios');
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, state: body.state || 'on' });
      return sendResult(res, await ios.action(resolved.deviceId, 'wifi', { state: body.state }));
    }

    if (req.method === 'POST' && url.pathname === '/api/ios/devmode/reveal') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId, 'ios');
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true });
      return sendResult(res, await ios.action(resolved.deviceId, 'devmode.reveal'));
    }

    if (req.method === 'POST' && url.pathname === '/api/ios/ddi/mount') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId, 'ios');
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, mountedAt: new Date().toISOString() });
      return sendResult(res, await ios.action(resolved.deviceId, 'ddi.mount'));
    }

    if (req.method === 'GET' && url.pathname === '/api/ios/crash-logs') {
      const resolved = resolveOrError(res, url.searchParams.get('deviceId'), 'ios');
      if (!resolved) return;
      if (IS_MOCK) {
        return core.sendJson(res, 200, {
          ok: true,
          entries: [{ name: 'UnityDemo-2026-12-02.ips', isDir: false, size: 4096, mtime: 1764650000000 }],
        });
      }
      return sendResult(res, await ios.action(resolved.deviceId, 'crashLogs.list'));
    }

    if (req.method === 'POST' && url.pathname === '/api/ios/crash-logs/pull') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId, 'ios');
      if (!resolved) return;
      const name = String(body.name || '').trim();
      if (!name) return core.sendError(res, 400, 'PATH_DENIED', 'Crash log name is required.');
      const session = core.createPullSession(path.posix.basename(name));
      if (IS_MOCK) {
        fs.writeFileSync(session.localPath, '{"app_name":"UnityDemo"}\n');
        return core.sendJson(res, 200, { ok: true, pullId: session.pullId, name: session.name, localPath: session.localPath });
      }
      const out = await ios.action(resolved.deviceId, 'crashLogs.pull', { name, localPath: session.localPath });
      if (!out || out.ok === false) {
        fs.rmSync(session.sessionDir, { recursive: true, force: true });
        return sendResult(res, out);
      }
      return core.sendJson(res, 200, { ok: true, pullId: session.pullId, name: session.name, localPath: session.localPath });
    }

    if (req.method === 'GET' && url.pathname === '/api/ios/mirror/capability') {
      const resolved = resolveOrError(res, url.searchParams.get('deviceId'), 'ios');
      if (!resolved) return;
      if (IS_MOCK) {
        return core.sendJson(res, 200, {
          ok: true,
          supported: false,
          iosVersion: '26.7.3',
          reason: 'Live mirroring needs iOS/iPadOS 27+. This device runs 26.7.3.',
        });
      }
      return sendResult(res, await ios.action(resolved.deviceId, 'mirror.capability'));
    }

    if (req.method === 'POST' && url.pathname === '/api/ios/mirror/start') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId, 'ios');
      if (!resolved) return;
      if (IS_MOCK) {
        return core.sendError(res, 409, 'MIRROR_UNSUPPORTED', 'Live mirroring needs iOS/iPadOS 27+. This device runs 26.7.3.');
      }
      return sendResult(res, await ios.action(resolved.deviceId, 'mirror.start'));
    }

    if (req.method === 'POST' && url.pathname === '/api/ios/mirror/stop') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId, 'ios');
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true });
      return sendResult(res, await ios.action(resolved.deviceId, 'mirror.stop'));
    }

    if (req.method === 'GET' && url.pathname === '/api/ios/mirror/status') {
      const resolved = resolveOrError(res, url.searchParams.get('deviceId'), 'ios');
      if (!resolved) return;
      if (IS_MOCK) return core.sendJson(res, 200, { ok: true, running: false, url: null, port: null });
      return sendResult(res, await ios.action(resolved.deviceId, 'mirror.status'));
    }

    if (req.method === 'GET' && url.pathname === '/api/android/mirror/capability') {
      const resolved = resolveOrError(res, url.searchParams.get('deviceId'), 'android');
      if (!resolved) return;
      if (IS_MOCK && !process.env.SCRCPY_SERVER_BIN) {
        return core.sendJson(res, 200, {
          ok: true,
          supported: true,
          scrcpyVersion: '5.0.1',
          serverReady: true,
          serverSource: 'mock',
        });
      }
      return sendResult(res, await android.action(resolved.deviceId, 'mirror.capability'));
    }

    if (req.method === 'POST' && url.pathname === '/api/android/mirror/start') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId, 'android');
      if (!resolved) return;
      if (IS_MOCK && !process.env.SCRCPY_SERVER_BIN) {
        const opts = {
          maxSize: body.maxSize === undefined ? 1024 : Number(body.maxSize) || 0,
          bitRate: Number(body.bitRate) || 8000000,
          maxFps: body.maxFps === undefined ? 60 : Number(body.maxFps) || 0,
          stayAwake: body.stayAwake !== false,
          showTouches: Boolean(body.showTouches),
        };
        const sess = {
          ok: true,
          running: true,
          width: 360,
          height: 800,
          codec: 'avc1.42c029',
          deviceName: 'Pixel 7',
          options: opts,
          wsPath: `/api/android/mirror/ws?deviceId=${encodeURIComponent(resolved.deviceId)}`,
        };
        mockAndroidMirrors.set(resolved.deviceId, sess);
        return core.sendJson(res, 200, sess);
      }
      return sendResult(res, await android.action(resolved.deviceId, 'mirror.start', body));
    }

    if (req.method === 'POST' && url.pathname === '/api/android/mirror/stop') {
      const body = await core.readBody(req);
      const resolved = resolveOrError(res, body.deviceId, 'android');
      if (!resolved) return;
      if (IS_MOCK && !process.env.SCRCPY_SERVER_BIN) {
        mockAndroidMirrors.delete(resolved.deviceId);
        return core.sendJson(res, 200, { ok: true });
      }
      return sendResult(res, await android.action(resolved.deviceId, 'mirror.stop'));
    }

    if (req.method === 'GET' && url.pathname === '/api/android/mirror/status') {
      const resolved = resolveOrError(res, url.searchParams.get('deviceId'), 'android');
      if (!resolved) return;
      if (IS_MOCK && !process.env.SCRCPY_SERVER_BIN) {
        const sess = mockAndroidMirrors.get(resolved.deviceId);
        return core.sendJson(res, 200, sess || { ok: true, running: false, width: 0, height: 0, codec: null, deviceName: null, options: null });
      }
      return sendResult(res, await android.action(resolved.deviceId, 'mirror.status'));
    }

    return core.sendError(res, 404, 'NOT_FOUND', 'Not found');
  } catch (err) {
    if (err && err.message === 'body too large') {
      return core.sendError(res, 413, 'INVALID_INPUT', 'Request body too large.');
    }
    if (err && err.message === 'invalid JSON body') {
      return core.sendError(res, 400, 'INVALID_INPUT', 'Invalid JSON body.');
    }
    return core.sendError(res, 500, 'INTERNAL_ERROR', String((err && err.message) || err));
  }
});

process.on('exit', () => devices.cleanup());
process.on('SIGINT', () => { devices.cleanup(); sseHub.closeAll(); process.exit(0); });
process.on('SIGTERM', () => { devices.cleanup(); sseHub.closeAll(); process.exit(0); });

server.on('upgrade', (req, socket, head) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/api/android/mirror/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const resolved = devices.resolveDevice(url.searchParams.get('deviceId'));
    if (!resolved || resolved.platform !== 'android') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const client = ws.acceptWebSocket(req, socket, head);
    if (!client) return;
    if (IS_MOCK && !process.env.SCRCPY_SERVER_BIN) {
      const sess = mockAndroidMirrors.get(resolved.deviceId);
      if (!sess) {
        client.close(1008, 'Mock mirror not running');
        return;
      }
      const metaInfo = Buffer.from(JSON.stringify({ codec: sess.codec, deviceName: sess.deviceName }), 'utf8');
      const meta = Buffer.allocUnsafe(9 + metaInfo.length);
      meta[0] = 0x01;
      meta.writeUInt32BE(sess.width, 1);
      meta.writeUInt32BE(sess.height, 5);
      metaInfo.copy(meta, 9);
      client.sendBinary(meta);
      return;
    }
    android.attachMirrorWebSocket(resolved.deviceId, client);
  } catch {
    try { socket.destroy(); } catch { /* ignore */ }
  }
});

function listen(port, attemptsLeft) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
      server.closeAllConnections();
      listen(port + 1, attemptsLeft - 1);
    } else {
      console.error(err.message);
      process.exit(1);
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`mobile-device-bridge server running at http://127.0.0.1:${port}`);
  });
}

listen(PORT, 10);
