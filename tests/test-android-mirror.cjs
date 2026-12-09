#!/usr/bin/env node
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const scrcpyMirror = require('../lib/scrcpy-mirror.cjs');

let failures = 0;
function pass(name) { console.log(`  PASS: ${name}`); }
function fail(name, detail) { failures++; console.log(`  FAIL: ${name}: ${detail}`); }

function check(name, fn) {
  try {
    fn();
    pass(name);
  } catch (e) {
    fail(name, e && e.stack ? e.message : String(e));
  }
}

function httpReq(port, urlPath, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const opts = { method, hostname: '127.0.0.1', port, path: urlPath };
    if (body) {
      opts.headers = { 'Content-Type': 'application/json' };
    }
    const req = http.request(opts, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function waitForHealth(port, timeoutMs = 10000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const r = await httpReq(port, '/api/health');
        if (r.status === 200) return resolve(JSON.parse(r.body));
      } catch {}
      if (Date.now() - start > timeoutMs) return reject(new Error('server did not become healthy'));
      setTimeout(tick, 120);
    };
    tick();
  });
}

function encodeClientTextFrame(str) {
  const payload = Buffer.from(str, 'utf8');
  const mask = crypto.randomBytes(4);
  let hdr;
  if (payload.length < 126) {
    hdr = Buffer.alloc(6);
    hdr[0] = 0x81;
    hdr[1] = 0x80 | payload.length;
    mask.copy(hdr, 2);
  } else {
    hdr = Buffer.alloc(8);
    hdr[0] = 0x81;
    hdr[1] = 0x80 | 126;
    hdr.writeUInt16BE(payload.length, 2);
    mask.copy(hdr, 4);
  }
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([hdr, masked]);
}

function connectTestWs(port, wsPath) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ port, host: '127.0.0.1' });
    const key = crypto.randomBytes(16).toString('base64');
    let rawBuf = Buffer.alloc(0);
    let upgraded = false;
    const frames = [];
    const waiters = [];

    const parseServerFrames = () => {
      while (rawBuf.length >= 2) {
        const opcode = rawBuf[0] & 0x0f;
        let len = rawBuf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (rawBuf.length < 4) return;
          len = rawBuf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (rawBuf.length < 10) return;
          len = Number(rawBuf.readBigUInt64BE(2));
          off = 10;
        }
        if (rawBuf.length < off + len) return;
        const payload = Buffer.from(rawBuf.subarray(off, off + len));
        rawBuf = rawBuf.subarray(off + len);
        if (opcode === 0x8) {
          sock.destroy();
          return;
        }
        frames.push({ opcode, payload });
        while (waiters.length && frames.length) {
          const w = waiters.shift();
          w(frames.shift());
        }
      }
    };

    sock.once('error', reject);
    sock.once('connect', () => {
      sock.write([
        `GET ${wsPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        '',
        '',
      ].join('\r\n'));
    });

    sock.on('data', (chunk) => {
      rawBuf = Buffer.concat([rawBuf, chunk]);
      if (!upgraded) {
        const idx = rawBuf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const hdr = rawBuf.subarray(0, idx).toString('utf8');
        if (!hdr.startsWith('HTTP/1.1 101')) {
          return reject(new Error('Expected 101 Switching Protocols, got: ' + hdr));
        }
        upgraded = true;
        sock.removeListener('error', reject);
        sock.on('error', () => {});
        rawBuf = rawBuf.subarray(idx + 4);
        parseServerFrames();
        resolve({
          sendJson: (obj) => sock.write(encodeClientTextFrame(JSON.stringify(obj))),
          nextFrame: (timeoutMs = 3000) => {
            if (frames.length) return Promise.resolve(frames.shift());
            return new Promise((res, rej) => {
              const t = setTimeout(() => rej(new Error('Timed out waiting for WS frame')), timeoutMs);
              waiters.push((f) => { clearTimeout(t); res(f); });
            });
          },
          close: () => { try { sock.destroy(); } catch {} },
        });
      } else {
        parseServerFrames();
      }
    });
  });
}

async function main() {
  console.log('test-android-mirror: scrcpy 5.0.1 unit + protocol + WebSocket integration');

  // 1. Unit tests
  check('parseAvcCodecFromConfig extracts baseline SPS profile/level', () => {
    const buf = Buffer.from('000000016742c0298d6816867f0000000168ce3880', 'hex');
    assert.strictEqual(scrcpyMirror.parseAvcCodecFromConfig(buf), 'avc1.42c029');
  });

  check('parseAvcCodecFromConfig extracts high profile SPS', () => {
    const buf = Buffer.from('0000016764002aacd9', 'hex');
    assert.strictEqual(scrcpyMirror.parseAvcCodecFromConfig(buf), 'avc1.64002a');
  });

  check('normalizeMirrorOptions clamps and preserves native 0', () => {
    assert.deepStrictEqual(scrcpyMirror.normalizeMirrorOptions({ maxSize: 0, bitRate: 999999999, maxFps: 0 }), {
      maxSize: 0,
      bitRate: 32000000,
      maxFps: 0,
      stayAwake: true,
      showTouches: false,
      audio: true,
    });
  });

  check('audio demux strips scrcpy packet headers before sending to the client', () => {
    // Regression: the audio stream is framed like video (4-byte codec tag, then
    // [8-byte pts][4-byte len][payload]). Forwarding it raw made the browser's
    // Opus decoder reject every packet, so there was no sound.
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'scrcpy-mirror.cjs'), 'utf8');
    const audioBlock = src.slice(src.indexOf('sess.audioSocket = audioSocket'));
    const demuxed = audioBlock.indexOf('readUInt32BE(8)') !== -1 &&
      audioBlock.indexOf('subarray(12, 12 + len)') !== -1 &&
      audioBlock.indexOf('broadcastAudio(sess, payload)') !== -1;
    const codecTagHandled = audioBlock.indexOf("toString('ascii')") !== -1;
    assert.ok(demuxed, 'audio packets must be demuxed, not forwarded raw');
    assert.ok(codecTagHandled, 'the 4-byte codec tag must be consumed once');
  });

  check('mirror audio defaults on and can be switched off', () => {
    assert.strictEqual(scrcpyMirror.normalizeMirrorOptions({}).audio, true);
    assert.strictEqual(scrcpyMirror.normalizeMirrorOptions({ audio: false }).audio, false);
    assert.strictEqual(scrcpyMirror.normalizeMirrorOptions({ audio: 0 }).audio, false);
  });

  check('serializeTouchMsg produces 32-byte scrcpy 5.0.1 touch packet', () => {
    const down = scrcpyMirror.serializeTouchMsg({ action: 0, x: 180, y: 400, w: 360, h: 800 });
    assert.strictEqual(down.length, 32);
    assert.strictEqual(down[0], 2);
    assert.strictEqual(down[1], 0);
    assert.strictEqual(down.readBigUInt64BE(2), 0xffffffffffffffffn);
    assert.strictEqual(down.readInt32BE(10), 180);
    assert.strictEqual(down.readInt32BE(14), 400);
    assert.strictEqual(down.readUInt16BE(18), 360);
    assert.strictEqual(down.readUInt16BE(20), 800);
    assert.strictEqual(down.readUInt16BE(22), 0xffff);
    const up = scrcpyMirror.serializeTouchMsg({ action: 1, x: 180, y: 400, w: 360, h: 800 });
    assert.strictEqual(up.readUInt16BE(22), 0);
  });

  check('serializeScrollMsg produces 21-byte scrcpy 5.0.1 scroll packet', () => {
    const msg = scrcpyMirror.serializeScrollMsg({ x: 100, y: 200, w: 360, h: 800, hscroll: 0, vscroll: -16 });
    assert.strictEqual(msg.length, 21);
    assert.strictEqual(msg[0], 3);
    assert.strictEqual(msg.readInt16BE(15), -32768);
  });

  check('serializeKeycodeMsg produces 14-byte scrcpy 5.0.1 keycode packet', () => {
    const msg = scrcpyMirror.serializeKeycodeMsg(0, 66, 0, 0);
    assert.strictEqual(msg.length, 14);
    assert.strictEqual(msg[0], 0);
    assert.strictEqual(msg[1], 0);
    assert.strictEqual(msg.readUInt32BE(2), 66);
  });

  check('serializeTextMsg truncates cleanly at 300 UTF-8 bytes', () => {
    const longText = '€'.repeat(120); // 360 bytes
    const msg = scrcpyMirror.serializeTextMsg(longText);
    assert.strictEqual(msg[0], 1);
    const len = msg.readUInt32BE(1);
    assert.strictEqual(len, 300);
    assert.strictEqual(msg.length, 305);
  });

  check('serializeControlAction maps navigation and video actions', () => {
    assert.strictEqual(scrcpyMirror.serializeControlAction('back').length, 4);
    assert.strictEqual(scrcpyMirror.serializeControlAction('home').length, 28);
    assert.strictEqual(scrcpyMirror.serializeControlAction('rotate')[0], 11);
    assert.strictEqual(scrcpyMirror.serializeControlAction('reset_video')[0], 17);
    assert.strictEqual(scrcpyMirror.serializeControlAction('nope'), null);
  });

  // 2. End-to-end backend + fake-adb + WebSocket test (UDV_MOCK=0)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'udv-mirror-test-'));
  const fakeServerJar = path.join(tmpDir, 'scrcpy-server');
  fs.writeFileSync(fakeServerJar, 'fake-scrcpy-server-5.0.1');
  const ctrlLog = path.join(tmpDir, 'ctrl.log');
  const PORT = 7815;

  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      UDV_MOCK: '0',
      UDV_TEST_PORT: String(PORT),
      ADB_BIN: path.join(__dirname, 'fixtures', 'fake-adb.cjs'),
      IOS_TOOL_BIN: path.join(__dirname, 'fixtures', 'fake-ios-tool.cjs'),
      SCRCPY_SERVER_BIN: fakeServerJar,
      FAKE_SCRCPY_STATE_DIR: tmpDir,
      FAKE_SCRCPY_CTRL_LOG: ctrlLog,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverErr = '';
  server.stderr.on('data', (d) => { serverErr += d.toString(); });

  try {
    await waitForHealth(PORT);

    const devRes = await httpReq(PORT, '/api/devices');
    const devs = JSON.parse(devRes.body);
    const androidDev = (devs.devices || []).find((d) => d.platform === 'android');
    if (androidDev && androidDev.capabilities.includes('mirror')) {
      pass('/api/devices reports mirror capability on Android device');
    } else {
      fail('/api/devices mirror capability', devRes.body);
    }

    const capRes = await httpReq(PORT, '/api/android/mirror/capability?deviceId=android%3ARF8M91XXXXX');
    const cap = JSON.parse(capRes.body);
    if (capRes.status === 200 && cap.ok && cap.supported === true && cap.scrcpyVersion === '5.0.1') {
      pass('/api/android/mirror/capability returns supported=true');
    } else {
      fail('/api/android/mirror/capability', `${capRes.status} ${capRes.body}`);
    }

    const startRes = await httpReq(PORT, '/api/android/mirror/start', 'POST', {
      deviceId: 'android:RF8M91XXXXX',
      maxSize: 1024,
      bitRate: 8000000,
    });
    const started = JSON.parse(startRes.body);
    if (startRes.status === 200 && started.ok && started.running && started.width === 360 && started.height === 800 && started.codec === 'avc1.42c029') {
      pass('/api/android/mirror/start negotiates scrcpy 5.0.1 stream (360x800, avc1.42c029)');
    } else {
      fail('/api/android/mirror/start', `${startRes.status} ${startRes.body}`);
    }

    const wsClient = await connectTestWs(PORT, started.wsPath);
    const f1 = await wsClient.nextFrame();
    const f2 = await wsClient.nextFrame();
    if (f1.payload[0] === 0x01 && f1.payload.readUInt32BE(1) === 360 && f1.payload.readUInt32BE(5) === 800) {
      pass('WebSocket sends binary META frame with dimensions and codec');
    } else {
      fail('WebSocket META frame', f1.payload.toString('hex'));
    }

    if (f2.payload[0] === 0x02 && (f2.payload[1] & 1) === 1 && f2.payload.toString('hex', 10, 15) === '0000000167') {
      pass('WebSocket sends binary VIDEO keyframe with merged Annex-B SPS/PPS');
    } else {
      fail('WebSocket VIDEO keyframe', f2.payload.toString('hex'));
    }

    wsClient.sendJson({ type: 'touch', action: 0, x: 180, y: 400, w: 360, h: 800 });
    wsClient.sendJson({ type: 'action', name: 'back' });
    wsClient.sendJson({ type: 'text', text: 'hi' });
    await new Promise((r) => setTimeout(r, 150));

    const ctrlHex = fs.existsSync(ctrlLog) ? fs.readFileSync(ctrlLog, 'utf8').trim() : '';
    if (ctrlHex.length > 0 && ctrlHex.includes('0200ffffffffffffffff')) {
      pass('WebSocket forwards touch/back/text control packets to scrcpy control socket');
    } else {
      fail('WebSocket control forwarding', ctrlHex || 'empty control log');
    }

    wsClient.close();

    const statusRes = await httpReq(PORT, '/api/android/mirror/status?deviceId=android%3ARF8M91XXXXX');
    const st = JSON.parse(statusRes.body);
    if (statusRes.status === 200 && st.running === true) pass('/api/android/mirror/status reports running=true');
    else fail('/api/android/mirror/status running', statusRes.body);

    const stopRes = await httpReq(PORT, '/api/android/mirror/stop', 'POST', { deviceId: 'android:RF8M91XXXXX' });
    if (stopRes.status === 200 && JSON.parse(stopRes.body).ok) pass('/api/android/mirror/stop succeeds');
    else fail('/api/android/mirror/stop', stopRes.body);

    const statusAfter = await httpReq(PORT, '/api/android/mirror/status?deviceId=android%3ARF8M91XXXXX');
    if (JSON.parse(statusAfter.body).running === false) pass('/api/android/mirror/status reports running=false after stop');
    else fail('/api/android/mirror/status after stop', statusAfter.body);
  } finally {
    server.kill('SIGTERM');
    await new Promise((resolve) => server.once('close', resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  if (serverErr && failures) console.log(`  server stderr: ${serverErr.slice(0, 500)}`);
  console.log(`test-android-mirror: ${failures ? 'FAIL' : 'done'}`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
