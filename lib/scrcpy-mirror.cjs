'use strict';

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const net = require('net');
const path = require('path');
const { getScrcpyDir } = require('./paths.cjs');
const { makeError } = require('./errors.cjs');

const SCRCPY_VERSION = '5.0.1';
const SCRCPY_SERVER_URL = 'https://github.com/Genymobile/scrcpy/releases/download/v5.0.1/scrcpy-server-v5.0.1';
const SCRCPY_SERVER_SHA256 = '764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536';
const DEVICE_SERVER_PATH = '/data/local/tmp/scrcpy-server.jar';
const MAX_SERVER_BYTES = 16 * 1024 * 1024;

const SC_PACKET_FLAG_CONFIG = 1n << 62n;
const SC_PACKET_FLAG_KEY_FRAME = 1n << 61n;
const SC_PACKET_PTS_MASK = SC_PACKET_FLAG_KEY_FRAME - 1n;

const SC_POINTER_ID_MOUSE = 0xffffffffffffffffn;

const MSG_TYPE_KEYCODE = 0;
const MSG_TYPE_TEXT = 1;
const MSG_TYPE_TOUCH = 2;
const MSG_TYPE_SCROLL = 3;
const MSG_TYPE_BACK_OR_SCREEN_ON = 4;
const MSG_TYPE_EXPAND_NOTIFICATIONS = 5;
const MSG_TYPE_COLLAPSE_PANELS = 7;
const MSG_TYPE_ROTATE_DEVICE = 11;
const MSG_TYPE_RESET_VIDEO = 17;

const WS_FRAME_META = 0x01;
const WS_FRAME_VIDEO = 0x02;
const WS_FRAME_AUDIO = 0x03;   // opus packets, back to back
const WS_FRAME_STATUS = 0x04;  // JSON control frame (stopped / error)

const sessions = new Map();
let serverDownloadPromise = null;

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function findInPath(names) {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        if (fs.statSync(full).isFile()) return full;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

async function resolveScrcpyServer({ verifyHash = true } = {}) {
  const envRaw = process.env.SCRCPY_SERVER_BIN !== undefined
    ? process.env.SCRCPY_SERVER_BIN
    : process.env.SCRCPY_SERVER_PATH;
  if (envRaw !== undefined) {
    const configured = String(envRaw || '').trim();
    if (configured && fs.existsSync(configured) && fs.statSync(configured).isFile()) {
      return { ready: true, source: 'env', path: configured, version: SCRCPY_VERSION, envOverride: true };
    }
    return { ready: false, source: 'missing', path: null, version: SCRCPY_VERSION, envOverride: true };
  }

  const managed = path.join(getScrcpyDir(), `scrcpy-server-v${SCRCPY_VERSION}`);
  const candidates = [{ source: 'managed', filePath: managed }];

  if (process.env.SCRCPY_BIN || process.env.SCRCPY_PATH) {
    const bin = String(process.env.SCRCPY_BIN || process.env.SCRCPY_PATH || '').trim();
    if (bin) {
      const dir = path.dirname(bin);
      candidates.push({ source: 'env-sibling', filePath: path.join(dir, 'scrcpy-server') });
      candidates.push({ source: 'env-share', filePath: path.resolve(dir, '..', 'share', 'scrcpy', 'scrcpy-server') });
    }
  }

  const exeName = process.platform === 'win32' ? 'scrcpy.exe' : 'scrcpy';
  const inPath = findInPath([exeName]);
  if (inPath) {
    let realBin = inPath;
    try { realBin = fs.realpathSync(inPath); } catch { /* ignore */ }
    const dir = path.dirname(realBin);
    candidates.push({ source: 'path-sibling', filePath: path.join(dir, 'scrcpy-server') });
    candidates.push({ source: 'path-share', filePath: path.resolve(dir, '..', 'share', 'scrcpy', 'scrcpy-server') });
  }

  if (process.platform === 'darwin') {
    candidates.push(
      { source: 'homebrew', filePath: '/opt/homebrew/share/scrcpy/scrcpy-server' },
      { source: 'homebrew-cellar', filePath: `/opt/homebrew/Cellar/scrcpy/${SCRCPY_VERSION}/share/scrcpy/scrcpy-server` },
      { source: 'usr-local', filePath: '/usr/local/share/scrcpy/scrcpy-server' }
    );
  } else if (process.platform === 'linux') {
    candidates.push(
      { source: 'usr-share', filePath: '/usr/share/scrcpy/scrcpy-server' },
      { source: 'usr-local', filePath: '/usr/local/share/scrcpy/scrcpy-server' }
    );
  }

  const seen = new Set();
  for (const item of candidates) {
    if (!item.filePath || seen.has(item.filePath)) continue;
    seen.add(item.filePath);
    try {
      if (!fs.statSync(item.filePath).isFile()) continue;
      if (verifyHash) {
        const digest = await sha256File(item.filePath);
        if (digest !== SCRCPY_SERVER_SHA256) continue;
      }
      return { ready: true, source: item.source, path: item.filePath, version: SCRCPY_VERSION };
    } catch {
      // ignore
    }
  }

  return { ready: false, source: 'missing', path: null, version: SCRCPY_VERSION };
}

function downloadFileWithRedirects(urlStr, destination, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(urlStr, { headers: { 'User-Agent': 'mobile-device-bridge' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('Too many redirects downloading scrcpy-server.'));
        const nextUrl = new URL(res.headers.location, urlStr).toString();
        downloadFileWithRedirects(nextUrl, destination, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Failed to download scrcpy-server (${res.statusCode}).`));
      }

      const len = Number(res.headers['content-length'] || 0);
      if (len && len > MAX_SERVER_BYTES) {
        res.destroy();
        return reject(new Error('scrcpy-server exceeded maximum allowed size.'));
      }

      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(destination, { flags: 'w' });
      let received = 0;

      res.on('data', (chunk) => {
        received += chunk.length;
        if (received > MAX_SERVER_BYTES) {
          req.destroy(new Error('scrcpy-server exceeded maximum allowed size.'));
          return;
        }
        hash.update(chunk);
      });
      out.once('error', reject);
      out.once('finish', () => resolve(hash.digest('hex')));
      res.once('error', reject);
      res.pipe(out);
    });
    req.setTimeout(60000, () => req.destroy(new Error('Timed out downloading scrcpy-server.')));
    req.once('error', reject);
  });
}

async function ensureScrcpyServer() {
  const existing = await resolveScrcpyServer();
  if (existing.ready) return existing;
  if (existing.envOverride) {
    throw makeError('TOOL_MISSING', 'SCRCPY_SERVER_BIN / SCRCPY_SERVER_PATH is set but missing.');
  }

  if (serverDownloadPromise) return serverDownloadPromise;

  serverDownloadPromise = (async () => {
    const dir = getScrcpyDir();
    await fs.promises.mkdir(dir, { recursive: true });
    const target = path.join(dir, `scrcpy-server-v${SCRCPY_VERSION}`);
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    try {
      const digest = await downloadFileWithRedirects(SCRCPY_SERVER_URL, tmp);
      if (digest !== SCRCPY_SERVER_SHA256) {
        throw new Error(`Checksum mismatch for scrcpy-server v${SCRCPY_VERSION}.`);
      }
      await fs.promises.rename(tmp, target);
      return { ready: true, source: 'managed', path: target, version: SCRCPY_VERSION };
    } finally {
      try { await fs.promises.rm(tmp, { force: true }); } catch { /* ignore */ }
    }
  })();

  try {
    return await serverDownloadPromise;
  } finally {
    serverDownloadPromise = null;
  }
}

function parseAvcCodecFromConfig(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return 'avc1.42c029';
  for (let i = 0; i < buf.length - 6; i++) {
    let start = -1;
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) {
      start = i + 3;
    } else if (i + 4 < buf.length && buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 0 && buf[i + 3] === 1) {
      start = i + 4;
    }
    if (start !== -1 && start + 3 < buf.length && (buf[start] & 0x1f) === 7) {
      const p = buf[start + 1].toString(16).padStart(2, '0');
      const c = buf[start + 2].toString(16).padStart(2, '0');
      const l = buf[start + 3].toString(16).padStart(2, '0');
      return `avc1.${p}${c}${l}`;
    }
  }
  return 'avc1.42c029';
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeMirrorOptions(raw = {}) {
  // Audio-out capture needs Android 11+. Default on; the UI can turn it off and
  // the start path falls back to video-only when the device rejects it.
  const wantAudio = raw.audio === undefined ? true : !!raw.audio;
  const maxSizeRaw = raw.maxSize === undefined ? 1024 : Number(raw.maxSize);
  const maxSize = maxSizeRaw === 0 ? 0 : clampInt(maxSizeRaw, 360, 4096, 1024);
  const bitRate = clampInt(raw.bitRate === undefined ? 8000000 : raw.bitRate, 500000, 32000000, 8000000);
  const maxFpsRaw = raw.maxFps === undefined ? 60 : Number(raw.maxFps);
  const maxFps = maxFpsRaw === 0 ? 0 : clampInt(maxFpsRaw, 15, 120, 60);
  const stayAwake = raw.stayAwake !== false;
  const showTouches = Boolean(raw.showTouches);
  return { maxSize, bitRate, maxFps, stayAwake, showTouches, audio: wantAudio };
}

function encodeMetaFrame(width, height, codec, deviceName) {
  const info = Buffer.from(JSON.stringify({ codec, deviceName: deviceName || '' }), 'utf8');
  const out = Buffer.allocUnsafe(9 + info.length);
  out[0] = WS_FRAME_META;
  out.writeUInt32BE(width >>> 0, 1);
  out.writeUInt32BE(height >>> 0, 5);
  info.copy(out, 9);
  return out;
}

function encodeVideoFrame(payload, { isKeyFrame = false, hasConfig = false, ptsUs = 0n } = {}) {
  const out = Buffer.allocUnsafe(10 + payload.length);
  out[0] = WS_FRAME_VIDEO;
  out[1] = (isKeyFrame ? 1 : 0) | (hasConfig ? 2 : 0);
  const ts = typeof ptsUs === 'bigint' ? ptsUs : BigInt(Math.max(0, Math.floor(Number(ptsUs) || 0)));
  out.writeBigUInt64BE(BigInt.asUintN(64, ts), 2);
  payload.copy(out, 10);
  return out;
}

function encodeAudioFrame(payload) {
  const out = Buffer.allocUnsafe(1 + payload.length);
  out[0] = WS_FRAME_AUDIO;
  payload.copy(out, 1);
  return out;
}

// Audio is not frame-addressable like video: it is one continuous opus stream.
// Chunks are forwarded as they arrive, in order.
function broadcastAudio(sess, chunk) {
  if (!chunk || !chunk.length || !sess.wsClients || !sess.wsClients.size) return;
  const frame = encodeAudioFrame(chunk);
  for (const ws of sess.wsClients) {
    try { ws.sendBinary(frame); } catch { /* client went away */ }
  }
}

function encodeStatusFrame(obj) {
  const data = Buffer.from(JSON.stringify(obj), 'utf8');
  const out = Buffer.allocUnsafe(1 + data.length);
  out[0] = WS_FRAME_STATUS;
  data.copy(out, 1);
  return out;
}

function writePosition(buf, offset, x, y, w, h) {
  const sw = Math.max(1, Math.min(0xffff, Math.round(w || 1)));
  const sh = Math.max(1, Math.min(0xffff, Math.round(h || 1)));
  const px = Math.max(0, Math.min(sw, Math.round(x || 0)));
  const py = Math.max(0, Math.min(sh, Math.round(y || 0)));
  buf.writeInt32BE(px, offset);
  buf.writeInt32BE(py, offset + 4);
  buf.writeUInt16BE(sw, offset + 8);
  buf.writeUInt16BE(sh, offset + 10);
}

function floatToI16FixedPoint(v) {
  const clamped = Math.max(-1, Math.min(1, v));
  if (clamped >= 1) return 0x7fff;
  if (clamped <= -1) return -0x8000;
  return Math.round(clamped * 32767);
}

function serializeTouchMsg(msg, session) {
  const buf = Buffer.alloc(32);
  const action = clampInt(msg.action, 0, 12, 0);
  const pointerId = msg.pointerId !== undefined ? BigInt(msg.pointerId) : SC_POINTER_ID_MOUSE;
  const w = msg.w || (session && session.width) || 1;
  const h = msg.h || (session && session.height) || 1;
  const pressure = action === 1 || action === 3 ? 0 : 0xffff;
  const actionButton = msg.actionButton !== undefined ? (msg.actionButton >>> 0) : 1;
  const buttons = msg.buttons !== undefined ? (msg.buttons >>> 0) : (action === 1 ? 0 : 1);

  buf[0] = MSG_TYPE_TOUCH;
  buf[1] = action & 0xff;
  buf.writeBigUInt64BE(BigInt.asUintN(64, pointerId), 2);
  writePosition(buf, 10, msg.x, msg.y, w, h);
  buf.writeUInt16BE(pressure, 22);
  buf.writeUInt32BE(actionButton, 24);
  buf.writeUInt32BE(buttons, 28);
  return buf;
}

function serializeScrollMsg(msg, session) {
  const buf = Buffer.alloc(21);
  const w = msg.w || (session && session.width) || 1;
  const h = msg.h || (session && session.height) || 1;
  const hs = Number(msg.hscroll || 0) / 16;
  const vs = Number(msg.vscroll || 0) / 16;
  buf[0] = MSG_TYPE_SCROLL;
  writePosition(buf, 1, msg.x, msg.y, w, h);
  buf.writeInt16BE(floatToI16FixedPoint(hs), 13);
  buf.writeInt16BE(floatToI16FixedPoint(vs), 15);
  buf.writeUInt32BE((msg.buttons || 0) >>> 0, 17);
  return buf;
}

function serializeKeycodeMsg(action, keycode, repeat = 0, metastate = 0) {
  const buf = Buffer.alloc(14);
  buf[0] = MSG_TYPE_KEYCODE;
  buf[1] = action & 0xff;
  buf.writeUInt32BE(keycode >>> 0, 2);
  buf.writeUInt32BE(repeat >>> 0, 6);
  buf.writeUInt32BE(metastate >>> 0, 10);
  return buf;
}

function truncateUtf8(str, maxBytes) {
  const buf = Buffer.from(String(str || ''), 'utf8');
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end);
}

function serializeTextMsg(text) {
  const strBuf = truncateUtf8(text, 300);
  if (!strBuf.length) return null;
  const buf = Buffer.allocUnsafe(5 + strBuf.length);
  buf[0] = MSG_TYPE_TEXT;
  buf.writeUInt32BE(strBuf.length, 1);
  strBuf.copy(buf, 5);
  return buf;
}

function serializeBackOrScreenOn(action) {
  return Buffer.from([MSG_TYPE_BACK_OR_SCREEN_ON, action & 0xff]);
}

function serializeControlAction(name) {
  switch (String(name || '')) {
    case 'back':
      return Buffer.concat([serializeBackOrScreenOn(0), serializeBackOrScreenOn(1)]);
    case 'home':
      return Buffer.concat([serializeKeycodeMsg(0, 3), serializeKeycodeMsg(1, 3)]);
    case 'recents':
      return Buffer.concat([serializeKeycodeMsg(0, 187), serializeKeycodeMsg(1, 187)]);
    case 'power':
      return Buffer.concat([serializeKeycodeMsg(0, 26), serializeKeycodeMsg(1, 26)]);
    case 'vol_up':
      return Buffer.concat([serializeKeycodeMsg(0, 24), serializeKeycodeMsg(1, 24)]);
    case 'vol_down':
      return Buffer.concat([serializeKeycodeMsg(0, 25), serializeKeycodeMsg(1, 25)]);
    case 'notifications':
      return Buffer.from([MSG_TYPE_EXPAND_NOTIFICATIONS]);
    case 'collapse':
      return Buffer.from([MSG_TYPE_COLLAPSE_PANELS]);
    case 'rotate':
      return Buffer.from([MSG_TYPE_ROTATE_DEVICE]);
    case 'reset_video':
      return Buffer.from([MSG_TYPE_RESET_VIDEO]);
    default:
      return null;
  }
}

function connectAndReadDummyByte(port, host = '127.0.0.1', timeoutMs = 1500) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port, host });
    let settled = false;

    const fail = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* ignore */ }
      resolve(null);
    };

    const onFirstData = (chunk) => {
      if (settled || !chunk || !chunk.length) return;
      settled = true;
      clearTimeout(timer);
      sock.removeListener('data', onFirstData);
      sock.removeListener('error', fail);
      sock.pause();
      sock.__initialChunk = chunk.length > 1 ? Buffer.from(chunk.subarray(1)) : null;
      sock.setNoDelay(true);
      resolve(sock);
    };

    const timer = setTimeout(fail, timeoutMs);
    sock.once('error', fail);
    sock.on('data', onFirstData);
    sock.once('close', () => {
      if (!settled) fail();
    });
  });
}

function connectControlSocket(port, host = '127.0.0.1', timeoutMs = 2000) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port, host });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok) {
        try { sock.destroy(); } catch { /* ignore */ }
        resolve(null);
      } else {
        sock.setNoDelay(true);
        resolve(sock);
      }
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

function runAdbCommand(adbPath, args, cleanEnv, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const child = spawn(adbPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(-1);
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => { stderr += String(err.message || err); finish(-1); });
    child.on('close', finish);
  });
}

function stopSession(serial) {
  const sess = sessions.get(serial);
  if (!sess) return false;
  sessions.delete(serial);
  sess.stopped = true;
  for (const ws of sess.wsClients) {
    try { ws.sendBinary(encodeStatusFrame({ type: 'stopped', reason: 'Mirror stopped.' })); } catch { /* ignore */ }
    try { ws.close(1000, 'Stopped'); } catch { /* ignore */ }
  }
  sess.wsClients.clear();
  try { if (sess.videoSocket && !sess.videoSocket.destroyed) sess.videoSocket.destroy(); } catch { /* ignore */ }
  try { if (sess.audioSocket && !sess.audioSocket.destroyed) sess.audioSocket.destroy(); } catch { /* ignore */ }
  try { if (sess.controlSocket && !sess.controlSocket.destroyed) sess.controlSocket.destroy(); } catch { /* ignore */ }
  try { if (sess.child && !sess.child.killed) sess.child.kill('SIGTERM'); } catch { /* ignore */ }
  if (sess.adbPath && sess.port) {
    runAdbCommand(sess.adbPath, ['-s', serial, 'forward', '--remove', `tcp:${sess.port}`], sess.cleanEnv, 2000).catch(() => {});
  }
  return true;
}

function stopAllSessions() {
  for (const serial of Array.from(sessions.keys())) {
    stopSession(serial);
  }
}

function getSessionStatus(serial) {
  const sess = sessions.get(serial);
  if (!sess || sess.stopped) {
    return { ok: true, running: false, width: 0, height: 0, codec: null, deviceName: null, options: null };
  }
  return {
    ok: true,
    running: true,
    width: sess.width,
    height: sess.height,
    codec: sess.codec,
    deviceName: sess.deviceName,
    audio: !!sess.audioSocket,
    options: sess.options,
    wsPath: `/api/android/mirror/ws?deviceId=${encodeURIComponent(`android:${serial}`)}`,
  };
}

function attachWebSocket(serial, wsClient) {
  const sess = sessions.get(serial);
  if (!sess || sess.stopped) {
    wsClient.sendBinary(encodeStatusFrame({ type: 'error', error: 'Android mirror session is not running.' }));
    wsClient.close(1008, 'Session not running');
    return false;
  }

  sess.wsClients.add(wsClient);

  if (sess.width > 0 && sess.height > 0) {
    wsClient.sendBinary(encodeMetaFrame(sess.width, sess.height, sess.codec || 'avc1.42c029', sess.deviceName));
  }
  if (sess.lastKeyframe) {
    wsClient.sendBinary(encodeVideoFrame(sess.lastKeyframe, {
      isKeyFrame: true,
      hasConfig: Boolean(sess.lastConfig),
      ptsUs: 0,
    }));
  } else if (sess.controlSocket && !sess.controlSocket.destroyed) {
    try { sess.controlSocket.write(Buffer.from([MSG_TYPE_RESET_VIDEO])); } catch { /* ignore */ }
  }
  if (sess.audioConfig) {
    wsClient.sendBinary(encodeAudioFrame(sess.audioConfig));
  }

  wsClient.on('message', (data, isBinary) => {
    if (sess.stopped || !sess.controlSocket || sess.controlSocket.destroyed || isBinary) return;
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    let payload = null;
    if (msg.type === 'touch') payload = serializeTouchMsg(msg, sess);
    else if (msg.type === 'scroll') payload = serializeScrollMsg(msg, sess);
    else if (msg.type === 'key') payload = serializeKeycodeMsg(clampInt(msg.action, 0, 2, 0), msg.keycode, msg.repeat, msg.metastate);
    else if (msg.type === 'text') payload = serializeTextMsg(msg.text);
    else if (msg.type === 'action') payload = serializeControlAction(msg.name);

    if (payload && payload.length) {
      try { sess.controlSocket.write(payload); } catch { /* ignore */ }
    }
  });

  wsClient.on('error', () => {
    sess.wsClients.delete(wsClient);
  });

  wsClient.on('close', () => {
    sess.wsClients.delete(wsClient);
  });

  return true;
}

async function getCapability(serial, deps) {
  const adb = await deps.resolveAdb();
  if (!adb.ready || !adb.path) {
    return {
      ok: true,
      supported: false,
      scrcpyVersion: SCRCPY_VERSION,
      reason: 'ADB is not installed.',
    };
  }
  const cleanEnv = deps.cleanAdbEnv();
  const ensured = await deps.ensureAdbServer(adb.path);
  if (!ensured.ok) {
    return {
      ok: true,
      supported: false,
      scrcpyVersion: SCRCPY_VERSION,
      reason: ensured.error || 'ADB server is not running.',
    };
  }
  const stateRes = await runAdbCommand(adb.path, ['-s', serial, 'get-state'], cleanEnv, 4000);
  const state = stateRes.stdout.trim();
  if (stateRes.code !== 0 || state !== 'device') {
    return {
      ok: true,
      supported: false,
      scrcpyVersion: SCRCPY_VERSION,
      reason: state ? `Android device state is "${state}".` : 'Android device is not ready for mirroring.',
    };
  }
  const srv = await resolveScrcpyServer();
  return {
    ok: true,
    supported: true,
    scrcpyVersion: SCRCPY_VERSION,
    serverReady: Boolean(srv.ready),
    serverSource: srv.source,
  };
}

async function startSession(serial, rawOpts, deps) {
  const options = normalizeMirrorOptions(rawOpts);
  const existing = sessions.get(serial);
  if (existing && !existing.stopped) {
    const sameOpts = existing.options.maxSize === options.maxSize &&
      existing.options.bitRate === options.bitRate &&
      existing.options.maxFps === options.maxFps &&
      existing.options.stayAwake === options.stayAwake &&
      existing.options.showTouches === options.showTouches;
    if (sameOpts) {
      return {
        ok: true,
        running: true,
        width: existing.width,
        height: existing.height,
        codec: existing.codec,
        deviceName: existing.deviceName,
        options: existing.options,
        wsPath: `/api/android/mirror/ws?deviceId=${encodeURIComponent(`android:${serial}`)}`,
      };
    }
    stopSession(serial);
  }

  const adb = await deps.resolveAdb();
  if (!adb.ready || !adb.path) {
    return makeError('TOOL_MISSING', 'ADB is not installed. Run Setup to download Android Platform-Tools.');
  }
  const cleanEnv = deps.cleanAdbEnv();
  const ensured = await deps.ensureAdbServer(adb.path);
  if (!ensured.ok) {
    return makeError('TOOL_ERROR', ensured.error || 'ADB server could not be started.', { status: 503 });
  }

  const stateRes = await runAdbCommand(adb.path, ['-s', serial, 'get-state'], cleanEnv, 5000);
  const devState = stateRes.stdout.trim();
  if (stateRes.code !== 0 || devState !== 'device') {
    return makeError('NO_DEVICE', devState ? `Android device state is "${devState}".` : `Android device ${serial} not ready.`, { status: 409 });
  }

  let srv;
  try {
    srv = await ensureScrcpyServer();
  } catch (err) {
    if (err && err.ok === false) return err;
    return makeError('TOOL_MISSING', `Could not prepare scrcpy-server v${SCRCPY_VERSION}: ${String((err && err.message) || err)}`, { status: 503 });
  }

  const pushRes = await runAdbCommand(adb.path, ['-s', serial, 'push', srv.path, DEVICE_SERVER_PATH], cleanEnv, 15000);
  if (pushRes.code !== 0) {
    return makeError('TOOL_ERROR', (pushRes.stderr || pushRes.stdout || 'Failed to push scrcpy-server to device.').trim());
  }

  const port = await deps.findFreePort(27183, 27283);
  if (!port) {
    return makeError('PORT_UNAVAILABLE', 'No free local port in 27183-27283 for Android mirror.', { status: 503 });
  }

  const scid = (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0');
  const forwardRes = await runAdbCommand(adb.path, ['-s', serial, 'forward', `tcp:${port}`, `localabstract:scrcpy_${scid}`], cleanEnv, 5000);
  if (forwardRes.code !== 0) {
    return makeError('TOOL_ERROR', (forwardRes.stderr || forwardRes.stdout || 'adb forward failed for scrcpy.').trim());
  }

  const serverArgs = [
    '-s', serial, 'shell',
    `CLASSPATH=${DEVICE_SERVER_PATH}`,
    'app_process', '/', 'com.genymobile.scrcpy.Server', SCRCPY_VERSION,
    `scid=${scid}`,
    'tunnel_forward=true',
    // Real audio-out capture over the local socket. Android 11+ only; on older
    // devices the server rejects it and we fall back to video-only below.
    `audio=${options.audio ? 'true' : 'false'}`,
    'audio_codec=opus',
    'audio_source=output',
    'video_codec=h264',
    `video_bit_rate=${options.bitRate}`,
    'clipboard_autosync=false',
    'power_on=true',
    'cleanup=true',
    'log_level=info',
  ];
  if (options.maxSize > 0) serverArgs.push(`max_size=${options.maxSize}`);
  if (options.maxFps > 0) serverArgs.push(`max_fps=${options.maxFps}`);
  if (options.stayAwake) serverArgs.push('stay_awake=true');
  if (options.showTouches) serverArgs.push('show_touches=true');

  const child = spawn(adb.path, serverArgs, { stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv });

  const sess = {
    serial,
    scid,
    port,
    adbPath: adb.path,
    cleanEnv,
    options,
    child,
    videoSocket: null,
    controlSocket: null,
    audioSocket: null,
    audioCodec: '',
    wsClients: new Set(),
    width: 0,
    height: 0,
    codec: 'avc1.42c029',
    deviceName: '',
    lastConfig: null,
    pendingConfig: null,
    lastKeyframe: null,
    audioConfig: null,
    stopped: false,
    serverLogs: '',
  };

  const cleanupStartup = () => {
    sess.stopped = true;
    try { if (sess.videoSocket && !sess.videoSocket.destroyed) sess.videoSocket.destroy(); } catch { /* ignore */ }
    try { if (sess.audioSocket && !sess.audioSocket.destroyed) sess.audioSocket.destroy(); } catch { /* ignore */ }
    try { if (sess.controlSocket && !sess.controlSocket.destroyed) sess.controlSocket.destroy(); } catch { /* ignore */ }
    try { if (!child.killed) child.kill('SIGTERM'); } catch { /* ignore */ }
    runAdbCommand(adb.path, ['-s', serial, 'forward', '--remove', `tcp:${port}`], cleanEnv, 2000).catch(() => {});
  };

  let childExited = false;
  let childExitCode = null;
  const onLog = (chunk) => {
    sess.serverLogs += chunk.toString();
    if (sess.serverLogs.length > 4096) sess.serverLogs = sess.serverLogs.slice(-4096);
  };
  child.stdout.on('data', onLog);
  child.stderr.on('data', onLog);
  child.on('close', (code) => {
    childExited = true;
    childExitCode = code;
    if (sessions.get(serial) === sess) {
      const reason = sess.serverLogs.trim() || `scrcpy-server exited (${code})`;
      for (const ws of sess.wsClients) {
        try { ws.sendBinary(encodeStatusFrame({ type: 'stopped', reason })); } catch { /* ignore */ }
      }
      stopSession(serial);
    }
  });

  // Poll for dummy byte on forwarded socket
  const startTimeoutMs = Number(process.env.ANDROID_MIRROR_START_TIMEOUT_MS || 12000);
  const deadline = Date.now() + startTimeoutMs;
  let videoSocket = null;
  while (Date.now() < deadline && !childExited && !sess.stopped) {
    videoSocket = await connectAndReadDummyByte(port, '127.0.0.1', 1200);
    if (videoSocket) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  if (!videoSocket) {
    const detail = sess.serverLogs.trim() || (childExited ? `scrcpy-server exited with code ${childExitCode}` : 'Timed out connecting to scrcpy-server.');
    cleanupStartup();
    return makeError(childExited ? 'MIRROR_EXITED' : 'MIRROR_START_TIMEOUT', detail);
  }
  sess.videoSocket = videoSocket;

  // scrcpy opens sockets in a fixed order and waits on each: video, then audio
  // (when enabled), then control. Skipping the audio connect deadlocks the server.
  if (options.audio) {
    // scrcpy sends its single dummy byte on the VIDEO socket only. Audio and
    // control are plain connects; waiting for a dummy byte here always timed out
    // and silently dropped audio.
    const audioSocket = await connectControlSocket(port, '127.0.0.1', 3000);
    if (!audioSocket) {
      // The device refused audio-out capture (Android 10 or older, or a locked
      // audio HAL). Kill this attempt and restart video-only so the mirror still
      // works; the caller retries once with audio disabled.
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      try { videoSocket.destroy(); } catch { /* ignore */ }
      // Clean up this attempt, then retry video-only from the top so the mirror
      // still works on a device that cannot capture audio.
      if (process.env.SCRCPY_AUDIO_DEBUG) {
        console.error('[scrcpy audio] fallback reason:\n' + sess.serverLogs.slice(-1500));
      }
      cleanupStartup();
      sessions.delete(serial);
      return startSession(serial, Object.assign({}, rawOpts, { audio: false }), deps);
    }
    sess.audioSocket = audioSocket;
    // The audio stream is framed exactly like video: a 4-byte codec id ("opus"),
    // then [8-byte pts/flags][4-byte payload length][payload] per packet. Handing
    // the browser those headers makes the Opus decoder reject every packet, which
    // is why sound stopped playing. Demux to bare payloads here.
    let audioBuf = Buffer.alloc(0);
    let audioStage = 0;   // 0 = waiting for the 4-byte codec tag, 1 = packets
    const drainAudio = () => {
      if (audioStage === 0) {
        if (audioBuf.length < 4) return;
        const tag = audioBuf.subarray(0, 4).toString('ascii');
        audioBuf = audioBuf.subarray(4);
        sess.audioCodec = tag === 'opus' ? 'opus' : tag;
        audioStage = 1;
      }
      while (audioBuf.length >= 12) {
        const flagsPts = audioBuf.readBigUInt64BE(0);
        const len = audioBuf.readUInt32BE(8);
        if (!len || len > MAX_SERVER_BYTES) { audioBuf = Buffer.alloc(0); return; }
        if (audioBuf.length < 12 + len) return;
        const payload = Buffer.from(audioBuf.subarray(12, 12 + len));
        audioBuf = audioBuf.subarray(12 + len);
        // Cache the OpusHead config packet so WebSocket clients connecting after
        // startup still receive the identification header before audio frames.
        if ((flagsPts & SC_PACKET_FLAG_CONFIG) !== 0n || payload.subarray(0, 8).toString('ascii') === 'OpusHead') {
          sess.audioConfig = payload;
        }
        broadcastAudio(sess, payload);
      }
    };
    audioSocket.on('data', (chunk) => {
      audioBuf = audioBuf.length ? Buffer.concat([audioBuf, chunk]) : chunk;
      drainAudio();
    });
    audioSocket.on('error', () => { /* handled by video/child teardown */ });
    if (audioSocket.__initialChunk && audioSocket.__initialChunk.length) {
      audioBuf = audioSocket.__initialChunk;
      audioSocket.__initialChunk = null;
      drainAudio();
    }
    audioSocket.resume();
  }

  const controlSocket = await connectControlSocket(port, '127.0.0.1', 3000);
  if (!controlSocket) {
    cleanupStartup();
    return makeError('MIRROR_EXITED', 'Failed to open scrcpy control channel.');
  }
  sess.controlSocket = controlSocket;
  controlSocket.on('data', () => { /* drain device messages */ });
  controlSocket.on('error', () => { /* handled by videoSocket/child */ });

  // Remove adb port forward once both sockets are connected
  runAdbCommand(adb.path, ['-s', serial, 'forward', '--remove', `tcp:${port}`], cleanEnv, 2000).catch(() => {});

  // Wait for device name (64B), codec id (4B), and initial session packet (12B)
  const handshake = await new Promise((resolve) => {
    let settled = false;
    let stage = 0; // 0=name(64), 1=codec(4), 2=demux
    let buf = Buffer.alloc(0);

    const finish = (ok, errObj) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, errObj });
    };

    const timer = setTimeout(() => {
      finish(false, makeError('MIRROR_START_TIMEOUT', 'Timed out waiting for scrcpy video stream header.'));
    }, startTimeoutMs);

    const broadcastFrame = (frameBuf, isKeyFrame) => {
      for (const ws of sess.wsClients) {
        if (!isKeyFrame && ws.writableLength() > 2 * 1024 * 1024) continue;
        ws.sendBinary(frameBuf);
      }
    };

    const processStream = () => {
      while (!sess.stopped) {
        if (stage === 0) {
          if (buf.length < 64) return;
          sess.deviceName = buf.subarray(0, 64).toString('utf8').replace(/\0+$/, '');
          buf = buf.subarray(64);
          stage = 1;
        }
        if (stage === 1) {
          if (buf.length < 4) return;
          const codecTag = buf.subarray(0, 4).toString('ascii');
          buf = buf.subarray(4);
          if (codecTag !== 'h264') {
            finish(false, makeError('MIRROR_EXITED', `Unsupported scrcpy video codec: ${codecTag}`));
            return;
          }
          stage = 2;
        }
        if (stage === 2) {
          if (buf.length < 12) return;
          const header = buf.subarray(0, 12);
          if ((header[0] & 0x80) !== 0) {
            const w = header.readUInt32BE(4);
            const h = header.readUInt32BE(8);
            buf = buf.subarray(12);
            if (!w || !h) {
              finish(false, makeError('MIRROR_EXITED', 'scrcpy reported empty video dimensions.'));
              return;
            }
            sess.width = w;
            sess.height = h;
            if (!settled) {
              sessions.set(serial, sess);
              finish(true);
            } else {
              const meta = encodeMetaFrame(w, h, sess.codec, sess.deviceName);
              for (const ws of sess.wsClients) ws.sendBinary(meta);
            }
            continue;
          }

          const ptsFlags = header.readBigUInt64BE(0);
          const len = header.readUInt32BE(8);
          if (!len || len > MAX_SERVER_BYTES) {
            finish(false, makeError('MIRROR_EXITED', `Invalid scrcpy packet size: ${len}`));
            return;
          }
          if (buf.length < 12 + len) return;
          const payload = Buffer.from(buf.subarray(12, 12 + len));
          buf = buf.subarray(12 + len);

          const isConfig = (ptsFlags & SC_PACKET_FLAG_CONFIG) !== 0n;
          const isKeyFrame = (ptsFlags & SC_PACKET_FLAG_KEY_FRAME) !== 0n;
          const ptsUs = ptsFlags & SC_PACKET_PTS_MASK;

          if (isConfig) {
            sess.lastConfig = payload;
            sess.pendingConfig = sess.pendingConfig ? Buffer.concat([sess.pendingConfig, payload]) : payload;
            const nextCodec = parseAvcCodecFromConfig(payload);
            if (nextCodec !== sess.codec) {
              sess.codec = nextCodec;
              if (settled && sess.width > 0 && sess.height > 0) {
                const meta = encodeMetaFrame(sess.width, sess.height, sess.codec, sess.deviceName);
                for (const ws of sess.wsClients) ws.sendBinary(meta);
              }
            }
          } else {
            let outPayload = payload;
            let hasConfig = false;
            if (sess.pendingConfig) {
              outPayload = Buffer.concat([sess.pendingConfig, payload]);
              sess.pendingConfig = null;
              hasConfig = true;
            }
            if (isKeyFrame) {
              sess.lastKeyframe = hasConfig
                ? outPayload
                : (sess.lastConfig ? Buffer.concat([sess.lastConfig, outPayload]) : outPayload);
            }
            if (settled) {
              const frame = encodeVideoFrame(outPayload, { isKeyFrame, hasConfig, ptsUs });
              broadcastFrame(frame, isKeyFrame || hasConfig);
            }
          }
        }
      }
    };

    videoSocket.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      processStream();
    });
    videoSocket.on('error', (err) => {
      if (!settled) finish(false, makeError('MIRROR_EXITED', String(err.message || err)));
      else if (sessions.get(serial) === sess) stopSession(serial);
    });
    videoSocket.on('close', () => {
      if (!settled) finish(false, makeError('MIRROR_EXITED', sess.serverLogs.trim() || 'scrcpy stream closed during startup.'));
      else if (sessions.get(serial) === sess) stopSession(serial);
    });

    if (videoSocket.__initialChunk && videoSocket.__initialChunk.length) {
      buf = videoSocket.__initialChunk;
      videoSocket.__initialChunk = null;
      processStream();
    }
    videoSocket.resume();
  });

  if (!handshake.ok) {
    cleanupStartup();
    sessions.delete(serial);
    // The device refused audio-out capture: retry once, video only, so an older
    // phone still mirrors instead of reporting a hard failure.
    if (handshake.errObj && handshake.errObj.retryWithoutAudio) {
      return startSession(serial, Object.assign({}, rawOpts, { audio: false }), deps);
    }
    return handshake.errObj;
  }

  return {
    ok: true,
    running: true,
    width: sess.width,
    height: sess.height,
    codec: sess.codec,
    deviceName: sess.deviceName,
    options: sess.options,
    wsPath: `/api/android/mirror/ws?deviceId=${encodeURIComponent(`android:${serial}`)}`,
  };
}

module.exports = {
  SCRCPY_VERSION,
  SCRCPY_SERVER_SHA256,
  resolveScrcpyServer,
  ensureScrcpyServer,
  parseAvcCodecFromConfig,
  normalizeMirrorOptions,
  serializeTouchMsg,
  serializeScrollMsg,
  serializeKeycodeMsg,
  serializeTextMsg,
  serializeControlAction,
  getCapability,
  startSession,
  stopSession,
  stopAllSessions,
  getSessionStatus,
  attachWebSocket,
};
