// Shared stub for the unity-device-viewer UI harness.
// Runs in the PAGE context via the preload, before index.html boots, so the app
// sees window.desktopApp and a fetch/EventSource stub from its very first call.
'use strict';
// Minimal PNG encoder so the image preview can be exercised for real: the app
// requests a streamed URL, and we also return an inline copy it can fall back to.
function makePngDataUrl(width, height) {
  const zlib = require('zlib');
  const crcTable = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  }
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0;
    for (let x = 0; x < width; x++) {
      raw[o++] = Math.floor(30 + (x / width) * 90);
      raw[o++] = Math.floor(60 + (y / height) * 120);
      raw[o++] = Math.floor(120 + ((x + y) / (width + height)) * 100);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ]);
  return 'data:image/png;base64,' + png.toString('base64');
}
const STUB_PNG = makePngDataUrl(900, 520);
const STUB_PNG_B64 = STUB_PNG.split(',')[1];

const ANDROID = {
  id: 'android:RF8M91TEST', platform: 'android', name: 'Pixel 7', model: 'panther',
  osVersion: '14', connection: 'usb', state: 'device',
  capabilities: ['logs', 'files', 'files.sdcard', 'files.appPrivate', 'files.pullFolder',
    'apps', 'apps.install', 'apps.uninstall', 'screenshot', 'device.reboot',
    'adb.restart', 'adb.kill', 'connect.tcp'],
  meta: { serial: 'RF8M91TEST', transport: 'usb' }
};

// A separately authorised Android that advertises mirror, so mirror checks do not
// have to change the capabilities of the plain test device.
const ANDROID_MIRROR = Object.assign({}, ANDROID, {
  id: 'android:RF8M91MIRROR',
  name: 'Pixel 7 (mirror)',
  capabilities: ANDROID.capabilities.concat(['mirror']),
  meta: { serial: 'RF8M91MIRROR', transport: 'usb' }
});

const IOS = {
  id: 'ios:00008020-TEST', platform: 'ios', name: 'iPad 8th Gen', model: 'iPad11,6',
  osVersion: '26.7.3', connection: 'wifi', state: 'paired',
  capabilities: ['logs', 'files', 'files.appPrivate', 'files.media', 'files.container',
    'files.pullFolder', 'apps', 'apps.install', 'apps.uninstall', 'screenshot',
    'screenshot.rotate', 'crashlogs', 'device.reboot', 'device.pair', 'device.devmode',
    'device.ddi', 'device.wifi', 'mirror'],
  meta: { udid: '00008020-TEST', devMode: true, ddi: true, tunnel: 'userspace' }
};

function routes() {
  return {
    '/api/health': { ok: true, version: '2.0.0', app: 'mobile-device-bridge' },
    '/api/devices': { ok: true, devices: [ANDROID, ANDROID_MIRROR, IOS], warnings: [] },
    '/api/devices/refresh': { ok: true, devices: [ANDROID, ANDROID_MIRROR, IOS], warnings: [] },
    '/api/setup/status': {
      ok: true,
      android: { ready: true, stage: 'ready', source: 'path', version: '35.0.0', path: '/x/adb', error: null, extras: {} },
      ios: { ready: true, stage: 'ready', source: 'venv', version: '11.67.2', path: '/x/pymd', error: null, extras: {} }
    },
    '/api/device/info?deviceId=android:RF8M91TEST': {
      ok: true, info: {
        id: 'android:RF8M91TEST', platform: 'android', name: 'Pixel 7', model: 'panther',
        osVersion: '14', build: 'UQ1A', connection: 'usb', state: 'device',
        battery: { capacity: 82, charging: false },
        storage: { total: 128000000000, available: 42000000000 },
        capabilities: ANDROID.capabilities, ios: null,
        android: { serial: 'RF8M91TEST', product: 'panther', device: 'panther', transport: 'usb' }
      }
    },
    '/api/device/info?deviceId=ios:00008020-TEST': {
      ok: true, info: {
        id: 'ios:00008020-TEST', platform: 'ios', name: 'iPad 8th Gen', model: 'iPad11,6',
        osVersion: '26.7.3', build: '23H131', connection: 'wifi', state: 'paired',
        battery: { capacity: 87, charging: true },
        storage: { total: 64000000000, available: 21000000000 },
        capabilities: IOS.capabilities, android: null,
        ios: { udid: '00008020-TEST', devMode: true, ddi: true, paired: true, tunnel: 'userspace' }
      }
    },
    '/api/apps?deviceId=android:RF8M91TEST': {
      ok: true, apps: [
        { appId: 'com.DefaultCompany.Game', name: 'My Game', version: '1.2.3', system: false, size: 88000000 },
        { appId: 'com.android.settings', name: 'Settings', version: '14', system: true, size: 21000000 }
      ]
    },
    '/api/apps?deviceId=ios:00008020-TEST': {
      ok: true, apps: [
        { appId: 'com.DefaultCompany.Game', name: 'My Game', version: '1.2.3', system: false },
        { appId: 'com.apple.mobilesafari', name: 'Safari', version: '26.0', system: true }
      ]
    },
    '/api/ios/mirror/capability?deviceId=ios:00008020-TEST': {
      ok: true, supported: false, iosVersion: '26.7.3', reason: 'Live mirroring needs iPadOS 27+.'
    },
    '/api/ios/mirror/status?deviceId=ios:00008020-TEST': { ok: true, running: false, url: '', port: 0 },
    '/api/ios/crash-logs?deviceId=ios:00008020-TEST': {
      ok: true, entries: [{ name: 'Unity-2026-01-02.ips', size: 48000 }]
    }
  };
}

function stubScript() {
  const table = routes();
  // QA: boot the same UI with nothing attached, to test the no-device state.
  if (process.env.UDV_STUB_EMPTY_DEVICES === '1') {
    table['/api/devices'] = { ok: true, devices: [], warnings: [] };
    table['/api/setup/status'] = {
      ok: true,
      android: { ready: true, stage: 'ready', source: 'path', version: '35.0.0', path: '/x/adb', error: null, extras: {} },
      ios: { ready: true, stage: 'ready', source: 'venv', version: '11.67.2', path: '/x/pymd', error: null, extras: {} }
    };
  }
  return `
  (function () {
    var TABLE = ${JSON.stringify(table)};
    var STUB_PNG = ${JSON.stringify(STUB_PNG)};
    var STUB_PNG_B64 = STUB_PNG.split(',')[1];
    window.__calls = [];
    window.desktopApp = {
      platform: 'darwin', isElectron: true,
      minimize: function () {}, maximize: function () {}, close: function () {},
      appVersion: function () { return Promise.resolve('2.0.0'); },
      showSaveDialog: function () { return Promise.resolve({ canceled: true }); },
      showOpenDialog: function () { return Promise.resolve({ canceled: true, filePaths: [] }); },
      showFolderDialog: function () { return Promise.resolve({ canceled: true, folderPath: null }); },
      copyStagedFile: function () { return Promise.resolve({ ok: true }); },
      saveStagedFile: function () { return Promise.resolve({ ok: true, path: '/tmp/x', size: 1 }); },
      openExternal: function () { return Promise.resolve({ ok: true }); },
      revealInFolder: function () { return Promise.resolve({ ok: true }); },
      getPathForFile: function () { return ''; }
    };

    function jsonResponse(body) {
      return Promise.resolve({
        ok: true, status: 200,
        headers: { get: function () { return 'application/json; charset=utf-8'; } },
        json: function () { return Promise.resolve(body); },
        text: function () { return Promise.resolve(JSON.stringify(body)); }
      });
    }

    // Logs / files list are the only routes whose shape the UI branches on deeply.
    window.fetch = function (url, init) {
      var method = (init && init.method) || 'GET';
      window.__calls.push({ url: url, method: method, body: init && init.body });
      // Query values arrive percent-encoded (deviceId contains ':'), so match on
      // the decoded form — same thing the server sees after parsing the URL.
      var key = url;
      try { key = decodeURIComponent(url); } catch (e) {}
      if (TABLE[key]) return jsonResponse(TABLE[key]);
      if (TABLE[url]) return jsonResponse(TABLE[url]);

      if (url === '/api/logs/start') return jsonResponse({ ok: true, running: true, filters: {} });
      if (url === '/api/logs/stop') return jsonResponse({ ok: true, running: false });
      if (url === '/api/logs/clear') return jsonResponse({ ok: true });
      if (url === '/api/files/list') {
        var body = JSON.parse((init && init.body) || '{}');
        if (body.target && body.target.kind === 'appPrivate' && !body.target.package) {
          return jsonResponse({ ok: false, code: 'INVALID_INPUT', error: 'package required' });
        }
        if (body.target && body.target.kind === 'container' && !body.target.bundleId) {
          return jsonResponse({ ok: false, code: 'INVALID_INPUT', error: 'bundleId required' });
        }
        return jsonResponse({
          ok: true, path: body.path,
          entries: [
            { name: 'DCIM', isDir: true, size: 0, mtime: 1767225600000 },
            { name: 'RPReplay_Final1699999999.MP4', isDir: false, size: 187000000, mtime: 1767225600000 },
            { name: 'screenshot.png', isDir: false, size: 220000, mtime: 1767225600000 },
            { name: 'scenario.mp4', isDir: false, size: 5400000, mtime: 1767225600000 },
            { name: 'notes.txt', isDir: false, size: 1200, mtime: 1767225600000 }
          ]
        });
      }
      if (url === '/api/files/preview') {
        var pbody = JSON.parse((init && init.body) || '{}');
        var name = String(pbody.path || '');
        if (/\\.png$/i.test(name)) {
          return jsonResponse({
            ok: true, kind: 'image', mime: 'image/png', encoding: 'url',
            content: STUB_PNG_B64,
            url: '/api/preview-file?previewId=prev-test&name=screenshot.png',
            bytesRead: 220000, totalSize: 220000, truncated: false
          });
        }
        if (/\\.mp4$/i.test(name)) {
          return jsonResponse({
            ok: true, kind: 'video', mime: 'video/mp4', encoding: 'url',
            url: '/api/preview-file?previewId=prev-test&name=scenario.mp4',
            bytesRead: 5400000, totalSize: 5400000, truncated: false
          });
        }
        return jsonResponse({
          ok: true, kind: 'text', mime: 'text/plain', encoding: 'utf8',
          content: 'Unity log line\\nSecond line', bytesRead: 1200, totalSize: 1200, truncated: false
        });
      }
      if (url === '/api/files/pull') {
        return jsonResponse({ ok: true, pullId: 'pull-1', name: 'scenario.mp4', state: 'running' });
      }
      if (url === '/api/files/pull/pull-1') {
        window.__pullPolls = (window.__pullPolls || 0) + 1;
        if (window.__pullPolls <= 2) {
          return jsonResponse({ ok: true, pullId: 'pull-1', state: 'running',
            percent: window.__pullPolls * 40, bytes: 2000000, total: 5400000,
            localPath: '', name: 'scenario.mp4' });
        }
        return jsonResponse({ ok: true, pullId: 'pull-1', state: 'done', percent: 100,
          bytes: 5400000, total: 5400000, localPath: '/tmp/scenario.mp4', name: 'scenario.mp4' });
      }
      if (url === '/api/files/delete') return jsonResponse({ ok: true });
      if (url === '/api/files/push') return jsonResponse({ ok: true, results: [{ localPath: '/a', name: 'a', status: 'pushed', bytes: 10 }] });
      if (url === '/api/device/screenshot') {
        return jsonResponse({ ok: true, previewId: 'prev-shot', name: 'screenshot.png',
          url: '/api/preview-file?previewId=prev-shot&name=screenshot.png' });
      }
      if (url === '/api/device/screenshot/save') return jsonResponse({ ok: true, path: '/tmp/shot.png' });
      if (url === '/api/adb/restart' || url === '/api/adb/kill') return jsonResponse({ ok: true, output: 'ok' });
      if (url === '/api/adb/connect') return jsonResponse({ ok: true, host: '1.2.3.4:5555', output: 'connected' });
      if (url === '/api/adb/pair') {
        var pb = JSON.parse((init && init.body) || '{}');
        if (pb.code === '000000') {
          return jsonResponse({ ok: false, code: 'TOOL_ERROR', error: 'Failed: wrong password or connection was dropped', output: 'Failed: wrong password' });
        }
        if (pb.code === '404404') {
          return jsonResponse({ ok: false, code: 'NOT_FOUND', error: 'Unknown route' });
        }
        return jsonResponse({ ok: true, host: pb.host, output: 'Successfully paired to ' + pb.host });
      }
      if (url === '/api/adb/tcpip') {
        return jsonResponse({ ok: true, port: 5555, deviceIp: '192.168.1.77', connectHost: '192.168.1.77:5555', output: 'restarting in TCP mode port: 5555' });
      }
      if (url === '/api/ios/ddi/mount') return jsonResponse({ ok: true, mountedAt: '/mnt' });
      if (url === '/api/ios/wifi') return jsonResponse({ ok: true, state: 'on' });
      if (url === '/api/ios/pair') return jsonResponse({ ok: true });
      if (url === '/api/device/reboot') return jsonResponse({ ok: true });
      if (url.indexOf('/api/apps/launch') === 0) return jsonResponse({ ok: true, pid: 42 });
      if (url.indexOf('/api/apps/terminate') === 0) return jsonResponse({ ok: true, pid: 42 });
      if (url === '/api/setup/install') return jsonResponse({ ok: true, started: true, alreadyRunning: false });
      if (url.indexOf('/api/android/mirror/capability') === 0) {
        return jsonResponse({ ok: true, supported: true, scrcpyVersion: '5.0.1', serverReady: true });
      }
      if (url.indexOf('/api/android/mirror/status') === 0) {
        return jsonResponse({
          ok: true,
          running: !!window.__mockMirrorRunning,
          width: window.__mockMirrorRunning ? 360 : 0,
          height: window.__mockMirrorRunning ? 800 : 0,
          codec: 'avc1.42c029'
        });
      }
      if (url === '/api/android/mirror/start') {
        window.__mockMirrorRunning = true;
        return jsonResponse({
          ok: true,
          running: true,
          width: 360,
          height: 800,
          codec: 'avc1.42c029',
          deviceName: 'Pixel 7',
          wsPath: '/api/android/mirror/ws?deviceId=android%3ARF8M91MIRROR'
        });
      }
      if (url === '/api/android/mirror/stop') {
        window.__mockMirrorRunning = false;
        return jsonResponse({ ok: true });
      }

      return jsonResponse({ ok: false, code: 'NOT_FOUND', error: 'stub has no route for ' + url });
    };

    // EventSource stub: captures listeners so the test can emit SSE events.
    window.__lastError = null;
    window.addEventListener('error', function (ev) {
      window.__lastError = (ev.error && ev.error.stack) ? String(ev.error.stack) : String(ev.message);
    });

    window.__es = [];
    window.EventSource = function (url) {
      var self = this;
      this.url = url;
      this.listeners = {};
      this.close = function () {};
      this.addEventListener = function (type, fn) { (self.listeners[type] = self.listeners[type] || []).push(fn); };
      this.emit = function (type, data) {
        (self.listeners[type] || []).forEach(function (fn) { fn({ data: JSON.stringify(data) }); });
      };
      window.__es.push(this);
    };
    window.__emit = function (type, data) {
      window.__es.forEach(function (es) { if (es.emit) es.emit(type, data); });
    };
    window.__wsSent = [];
    window.__wsSockets = [];
    window.WebSocket = function (url) {
      var self = this;
      this.url = url;
      this.readyState = 1;
      this.onmessage = null;
      this.onclose = null;
      this.onerror = null;
      this.send = function (msg) { window.__wsSent.push(msg); };
      this.close = function () {
        this.readyState = 3;
        if (typeof self.onclose === 'function') self.onclose({});
      };
      window.__wsSockets.push(this);
    };
    // Deliver a binary frame from "the server" to the newest mirror socket.
    window.__mirrorRecv = function (bytes) {
      var ws = window.__wsSockets[window.__wsSockets.length - 1];
      if (!ws || typeof ws.onmessage !== 'function') return false;
      var buf = new Uint8Array(bytes).buffer;
      ws.onmessage({ data: buf });
      return true;
    };
    // Simulate the server dropping the mirror socket.
    window.__mirrorDrop = function () {
      var ws = window.__wsSockets[window.__wsSockets.length - 1];
      if (!ws || typeof ws.onclose !== 'function') return false;
      ws.onclose({});
      return true;
    };
  })();`;
}

module.exports = { stubScript: stubScript };
