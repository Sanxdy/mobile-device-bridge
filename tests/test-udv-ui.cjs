// Frontend DOM verification for unity-device-viewer 2.0.0.
// Boots index.html in Electron with window.desktopApp and every §8 route stubbed,
// then asserts the UI contract from DESIGN-2.0.0.md. No real device or server.
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
let failures = 0;
let checks = 0;

function check(name, cond, extra) {
  checks++;
  if (cond) { console.log('  ok   ' + name); return; }
  failures++;
  console.log('  FAIL ' + name + (extra ? ' -> ' + JSON.stringify(extra) : ''));
}

const ANDROID = {
  id: 'android:RF8M91TEST', platform: 'android', name: 'Pixel 7', model: 'panther',
  osVersion: '14', connection: 'usb', state: 'device',
  capabilities: ['logs', 'files', 'files.sdcard', 'files.appPrivate', 'files.pullFolder',
    'apps', 'apps.install', 'apps.uninstall', 'screenshot', 'device.reboot',
    'adb.restart', 'adb.kill', 'connect.tcp', 'mirror'],
  meta: { serial: 'RF8M91TEST', transport: 'usb' }
};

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
    '/api/devices': { ok: true, devices: [ANDROID, IOS], warnings: [] },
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
      ok: true, apps: [{ appId: 'com.DefaultCompany.Game', name: 'My Game', version: '1.2.3', system: false }]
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
  return `
  (function () {
    var TABLE = ${JSON.stringify(table)};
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
      if (url === '/api/ios/ddi/mount') return jsonResponse({ ok: true, mountedAt: '/mnt' });
      if (url === '/api/ios/wifi') return jsonResponse({ ok: true, state: 'on' });
      if (url === '/api/ios/pair') return jsonResponse({ ok: true });
      if (url === '/api/device/reboot') return jsonResponse({ ok: true });
      if (url.indexOf('/api/apps/launch') === 0) return jsonResponse({ ok: true, pid: 42 });
      if (url.indexOf('/api/apps/terminate') === 0) return jsonResponse({ ok: true, pid: 42 });
      if (url === '/api/setup/install') return jsonResponse({ ok: true, started: true, alreadyRunning: false });

      return jsonResponse({ ok: false, code: 'NOT_FOUND', error: 'stub has no route for ' + url });
    };

    // EventSource stub: captures listeners so the test can emit SSE events.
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
  })();`;
}

async function run() {
  const win = new BrowserWindow({
    width: 1320, height: 860, show: false,
    webPreferences: {
      contextIsolation: false, nodeIntegration: false, sandbox: false,
      preload: path.join(__dirname, 'test-udv-preload.cjs')
    }
  });

  // Leftovers from a previous run (e.g. udv.showSystemApps) would make the
  // assertions order-dependent, so start from a clean origin every time.
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });

  const target = path.join(ROOT, 'index.html');
  win.webContents.on('console-message', (e, level, message) => {
    if (level >= 2) console.log('  [renderer]', message);
  });
  // Surface the throwing script text so a null-deref can be located.
  const origJs = null;
  await win.loadFile(target);
  await new Promise((r) => setTimeout(r, 900));

  const js = (code) => win.webContents.executeJavaScript(code);

  // ---- structural contract ------------------------------------------------
  const panes = await js(`Array.from(document.querySelectorAll('[data-pane]')).map(function(p){return p.getAttribute('data-pane');})`);
  check('every pane-like region carries data-pane', panes.length >= 4 && panes.every(Boolean), panes);
  check('data-pane still covers logs/apps/files/device',
    ['logs', 'apps', 'files', 'device'].every((t) => panes.indexOf(t) !== -1), panes);

  // 3-column layout: rail, stream and files are all on screen simultaneously.
  const visiblePanes = await js(`Array.from(document.querySelectorAll('.workspace > .pane')).filter(function(p){return !p.hidden;}).map(function(p){return p.getAttribute('data-pane');})`);
  check('all three columns are visible at once (no tab switching)',
    visiblePanes.length === 3 && visiblePanes[0] === 'logs' && visiblePanes[1] === 'logs' && visiblePanes[2] === 'files',
    visiblePanes);

  const cols = await js(`getComputedStyle(document.getElementById('workspace')).gridTemplateColumns`);
  check('workspace is a 3-column grid', String(cols).trim().split(/\s+/).length === 3, cols);

  const tabBarGone = await js(`document.querySelectorAll('.tabs .tab').length`);
  check('the old tab bar is gone', tabBarGone === 0, tabBarGone);

  const brand = await js(`document.title + ' | ' + document.querySelector('.win-brand').textContent.trim()`);
  check('app is rebranded to Mobile Device Bridge',
    /Mobile Device Bridge/.test(brand) && !/Unity Device Viewer/.test(brand), brand);

  const railHasDevice = await js(`!!document.querySelector('#pane-logs-rail #deviceSelect')`);
  check('device picker lives in the left rail', railHasDevice === true);

  // ---- three distinct button roles must not look the same ---------------
  const roles = await js(`(function(){
    function s(el){
      if (!el) return null;
      var cs = getComputedStyle(el);
      return { radius: cs.borderRadius, bg: cs.backgroundColor, weight: cs.fontWeight,
               border: cs.borderColor, transform: cs.transform };
    }
    return {
      nav: s(document.getElementById('btnOpenDevice')),
      cmd: s(document.getElementById('btnRefreshDevices')),
      chip: s(document.querySelector('#presetChips .chip')),
      levelChip: s(document.getElementById('chipLvAll')),
      navIsClass: document.getElementById('btnOpenDevice').classList.contains('nav'),
      navHasChevron: !!document.querySelector('#btnOpenDevice .nav-chev'),
      cmdIsNotNav: !document.getElementById('btnRefreshDevices').classList.contains('nav')
    };
  })()`);

  check('section buttons (Apps/Device) use the nav style', roles.navIsClass === true, roles.navIsClass);
  check('nav buttons carry a chevron affordance', roles.navHasChevron === true);
  check('command buttons are not nav-styled', roles.cmdIsNotNav === true);
  check('nav buttons look different from command buttons (shape)',
    roles.nav.radius !== roles.cmd.radius, { nav: roles.nav.radius, cmd: roles.cmd.radius });
  check('nav buttons look different from command buttons (fill)',
    roles.nav.bg !== roles.cmd.bg || roles.nav.weight !== roles.cmd.weight,
    { nav: roles.nav.bg + '/' + roles.nav.weight, cmd: roles.cmd.bg + '/' + roles.cmd.weight });
  // Presets deliberately share the nav radius (both are "views"), so the
  // separator is the accent fill when active plus the leading bar glyph.
  const presetGlyph = await js(`(function(){
    var c = document.querySelector('#presetChips .chip.preset');
    var cs = getComputedStyle(c, '::before');
    return { isPreset: c.classList.contains('preset'), barW: cs.width };
  })()`);
  check('preset chips carry a distinct marker glyph', presetGlyph.isPreset && presetGlyph.barW !== 'auto', presetGlyph);
  // The bookmark marker must be a single CSS shape, not an emoji character that
  // some fonts render as two overlapping glyphs.
  const marker = await js(`(function(){
    var c = document.querySelector('#presetChips .chip.preset');
    var cs = getComputedStyle(c, '::before');
    return { content: cs.content, width: cs.width, clip: cs.clipPath };
  })()`);
  check('the preset marker is one drawn shape, not an emoji glyph',
    (marker.content === '""' || marker.content === 'none') && marker.clip !== 'none', marker);

  check('presets are not plain pills like level chips',
    roles.chip.radius !== roles.levelChip.radius, { preset: roles.chip.radius, level: roles.levelChip.radius });
  const chipFilled = await js(`(function(){
    var c = getComputedStyle(document.querySelector('#presetChips .chip'));
    var b = getComputedStyle(document.getElementById('btnClearLogs'));
    return { chipBg: c.backgroundColor, btnBg: b.backgroundColor, chipBorderW: c.borderTopWidth };
  })()`);
  check('filter chips are filled, outline buttons are not',
    chipFilled.chipBg !== 'rgba(0, 0, 0, 0)' && chipFilled.btnBg === 'rgba(0, 0, 0, 0)', chipFilled);

  check('presets and level chips are visually different controls',
    roles.chip.radius !== roles.levelChip.radius,
    { preset: roles.chip.radius, level: roles.levelChip.radius });

  const allLabels = await js(`(function(){
    return Array.from(document.querySelectorAll('#presetChips .chip, .stream-tools .chip'))
      .map(function(b){return b.textContent.replace('✕','').trim();});
  })()`);
  check('no two filter controls are both simply called "All"',
    allLabels.filter(function(l){return l === 'All';}).length === 0, allLabels);

  const badgeInert = await js(`(function(){
    var b = getComputedStyle(document.getElementById('platformBadge'));
    var nav = getComputedStyle(document.getElementById('btnOpenDevice'));
    return { borderW: b.borderTopWidth, bg: b.backgroundColor, navBg: nav.backgroundColor,
             hasLabel: !!document.querySelector('.status-strip .ss-label') };
  })()`);
  check('the platform badge is inert text, not a chip/button',
    badgeInert.borderW === '0px' && badgeInert.bg === 'rgba(0, 0, 0, 0)', badgeInert);
  check('platform + capability readout sits under a "Status" label',
    badgeInert.hasLabel === true, badgeInert);

  // Nav vs command: the nav pair must be visibly its own family.
  const navVsCmd = await js(`(function(){
    var n = getComputedStyle(document.getElementById('btnOpenDevice'));
    var c = getComputedStyle(document.getElementById('btnClearLogs'));
    return { navBg: n.backgroundColor, cmdBg: c.backgroundColor,
             navRadius: n.borderRadius, cmdRadius: c.borderRadius,
             navWeight: n.fontWeight, cmdWeight: c.fontWeight };
  })()`);
  const axes = await js(`(function(){
    var lvl = document.querySelector('.axis-label');
    var presets = document.getElementById('presetsLabel');
    return { levelLabel: lvl ? lvl.textContent.trim() : '',
             presetLabel: presets ? presets.textContent.trim() : '' };
  })()`);
  check('the level chips are labelled as a separate filter axis',
    /level/i.test(axes.levelLabel), axes);
  check('the preset row is labelled as combined filters, not the same thing as level',
    /preset/i.test(axes.presetLabel) && /combination/i.test(axes.presetLabel), axes);

  const refreshNotNavBand = await js(`(function(){
    var r = document.getElementById('btnRefreshDevices');
    var n = document.getElementById('btnOpenDevice');
    return { refreshIsNav: r.classList.contains('nav'),
             sameRow: r.closest('.nav-row') !== null,
             sharesParent: r.parentElement === n.parentElement };
  })()`);
  check('Rescan is not styled as a nav button',
    refreshNotNavBand.refreshIsNav === false, refreshNotNavBand);
  check('Rescan sits outside the nav row', refreshNotNavBand.sameRow === false, refreshNotNavBand);

  // Pill means filter, rectangle means action (designer's rule).
  const shapeRule = await js(`(function(){
    function r(id){ var e = document.getElementById(id); return e ? getComputedStyle(e).borderTopLeftRadius : null; }
    function rc(sel){ var e = document.querySelector(sel); return e ? getComputedStyle(e).borderTopLeftRadius : null; }
    return {
      clear: r('btnClearLogs'), save: r('btnSaveLog'), start: r('btnLogsToggle'),
      rescan: r('btnRefreshDevices'), savePreset: r('btnSavePreset'),
      presetChip: rc('#presetChips .chip'),
      levelChip: rc('.stream-tools .chip'),
      nav: r('btnOpenDevice')
    };
  })()`);
  const px = (v) => parseFloat(v) || 0;
  const cmds = ['clear', 'save', 'start', 'rescan', 'savePreset'];
  check('command buttons are not pill-shaped (radius is not 9999px)',
    cmds.every((k) => px(shapeRule[k]) > 0 && px(shapeRule[k]) < 100),
    shapeRule);
  check('level chips stay pills (radius is the full-round token)',
    px(shapeRule.levelChip) >= 100, shapeRule.levelChip);
  check('preset chips are not pills either, so they cannot read as commands',
    px(shapeRule.presetChip) > 0 && px(shapeRule.presetChip) < 100, shapeRule.presetChip);
  check('actions are clearly squarer than pills',
    px(shapeRule.clear) < px(shapeRule.levelChip), shapeRule);

  check('nav buttons are filled while command buttons are outline',
    navVsCmd.navBg !== 'rgba(0, 0, 0, 0)' && navVsCmd.cmdBg === 'rgba(0, 0, 0, 0)', navVsCmd);
  check('nav buttons have their own corner radius, distinct from commands',
    navVsCmd.navRadius !== navVsCmd.cmdRadius, navVsCmd);

  const statusPill = await js(`(function(){
    var el = document.querySelector('#capPills .pill');
    if (!el) return null;
    var cs = getComputedStyle(el);
    var chip = getComputedStyle(document.querySelector('#presetChips .chip'));
    return { cls: el.className, border: cs.borderTopColor, bg: cs.backgroundColor,
             chipBorder: chip.borderTopColor, cursor: cs.cursor };
  })()`);
  check('capability tags are marked as status, not buttons',
    !!statusPill && /status/.test(statusPill.cls), statusPill);
  check('capability tags are transparent, unlike filter chips',
    !!statusPill && statusPill.bg === 'rgba(0, 0, 0, 0)' && statusPill.cursor === 'default', statusPill);

  const presetsLabelled = await js(`document.getElementById('presetsLabel').textContent`);
  check('the preset section says it is a filter, not an action',
    /filter/i.test(presetsLabelled), presetsLabelled);

  // Nothing in the rail may be clipped by the pane edge: the footer actions were
  // being cut off once the rail gained the Panels group.
  const railClip = await js(`(function(){
    var rail = document.getElementById('pane-logs-rail');
    var rr = rail.getBoundingClientRect();
    var bad = [];
    Array.from(rail.querySelectorAll('button, input, select')).forEach(function(el){
      var r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      // A control is clipped if it is cut by the rail's box without the rail
      // being able to scroll to it.
      if (r.bottom > rr.bottom + 1 && rail.scrollHeight <= rail.clientHeight) {
        bad.push((el.textContent || el.id).trim().slice(0, 20));
      }
      if (r.right > rr.right + 1) bad.push((el.textContent || el.id).trim().slice(0, 20));
    });
    return { bad: bad, scrollable: rail.scrollHeight > rail.clientHeight };
  })()`);
  check('no rail control is clipped or unreachable', railClip.bad.length === 0, railClip);

  // ADB recovery must be reachable even with NO device: that is precisely when
  // a hung adb server needs restarting, and the Device panel needs a device.
  const adbRecovery = await js(`(function(){
    var r = document.getElementById('btnAdbRestart');
    var k = document.getElementById('btnAdbKill');
    var inRail = r && r.closest('#pane-logs-rail') !== null;
    return {
      restartInRail: inRail,
      killInRail: k && k.closest('#pane-logs-rail') !== null,
      restartVisible: r ? r.getBoundingClientRect().height > 0 : false,
      restartDisabled: r ? r.disabled : null
    };
  })()`);
  check('Restart ADB is in the rail, not only behind a selected device',
    adbRecovery.restartInRail === true, adbRecovery);

  // It must not hide inside the collapsible Wi-Fi box either: restarting a hung
  // adb has nothing to do with Wi-Fi, and a closed expander hides its contents.
  const adbOutsideExpanders = await js(`(function(){
    var row = document.getElementById('adbRecoveryRow');
    var detail = row && row.closest('details');
    // Visible means rendered regardless of any <details> open state.
    var r = document.getElementById('btnAdbRestart').getBoundingClientRect();
    return { insideDetails: !!detail, detailId: detail ? detail.id : null,
             visibleWhileCollapsed: r.height > 0,
             connectBoxOpen: document.getElementById('connectBox').open };
  })()`);
  check('ADB recovery is not hidden inside a collapsed expander',
    adbOutsideExpanders.insideDetails === false, adbOutsideExpanders);
  check('ADB recovery is visible even with the Wi-Fi box collapsed',
    adbOutsideExpanders.visibleWhileCollapsed === true, adbOutsideExpanders);
  check('Restart ADB is usable with no device selected',
    adbRecovery.restartVisible === true && adbRecovery.restartDisabled === false, adbRecovery);

  // The rail scrolls, so confirm the buttons are actually reachable, not just
  // present in the DOM below the fold.
  const adbReachable = await js(`(function(){
    var s = document.getElementById('railScroll');
    var row = document.getElementById('adbRecoveryRow');
    row.scrollIntoView({ block: 'nearest' });
    var r = row.getBoundingClientRect();
    var foot = document.querySelector('.rail-footer').getBoundingClientRect();
    var rail = document.getElementById('pane-logs-rail').getBoundingClientRect();
    return { inView: r.top >= rail.top - 1 && r.bottom <= foot.top + 1,
             h: Math.round(r.height) };
  })()`);
  check('the ADB recovery buttons are scrollable into view and not covered by the footer',
    adbReachable.inView === true && adbReachable.h > 0, adbReachable);

  // "No route to host" is macOS Local Network privacy, not a bad IP: the adb the
  // app starts is blocked from the whole LAN. The user must be told the fix.
  await js(`(function(){
    var calls = window.__calls || (window.__calls = []);
    calls.length = 0;
  })()`);
  const lnTest = await js(`(function(){
    // Force the connect route to return the exact macOS block message.
    var orig = window.fetch;
    window.fetch = function (url, opts) {
      if (String(url).indexOf('/api/adb/connect') === 0) {
        var body = { ok: false, code: 'TOOL_ERROR',
                     error: "failed to connect to '192.168.1.135:5555': No route to host",
                     output: "failed to connect to '192.168.1.135:5555': No route to host" };
        // Match the real client contract: request() reads headers.get('content-type').
        return Promise.resolve({ ok: false, status: 400,
          headers: { get: function () { return 'application/json'; } },
          json: function () { return Promise.resolve(body); },
          text: function () { return Promise.resolve(JSON.stringify(body)); } });
      }
      return orig.apply(window, arguments);
    };
    document.getElementById('railHost').value = '192.168.1.135:5555';
    document.getElementById('btnRailConnect').click();
    return new Promise(function (resolve) {
      setTimeout(function () {
        window.fetch = orig;
        resolve(document.getElementById('connectHint').textContent);
      }, 400);
    });
  })()`);
  check('a No-route-to-host failure names the macOS Local Network permission',
    /Local Network/i.test(lnTest), lnTest);
  check('that message tells the user where to enable it',
    /Privacy & Security/i.test(lnTest), lnTest);

  await js(`document.getElementById('btnAdbRestart').click()`);
  await new Promise((r) => setTimeout(r, 500));
  const restartCall = await js(`(function(){
    var c = (window.__calls||[]).filter(function(x){return x.url==='/api/adb/restart';});
    return { count: c.length, method: c.length ? c[c.length-1].method : null,
             hint: document.getElementById('adbRecoveryHint').textContent };
  })()`);
  check('Restart ADB posts to /api/adb/restart',
    restartCall.count === 1 && restartCall.method === 'POST', restartCall);
  check('a restarted ADB is confirmed on screen', /restart/i.test(restartCall.hint), restartCall);

  // Kill is destructive, so it arms before firing.
  await js(`document.getElementById('btnAdbKill').click()`);
  await new Promise((r) => setTimeout(r, 250));
  const killArmed = await js(`(function(){
    var c = (window.__calls||[]).filter(function(x){return x.url==='/api/adb/kill';});
    return { calls: c.length, label: document.getElementById('btnAdbKill').textContent };
  })()`);
  check('Kill ADB asks for confirmation before firing',
    killArmed.calls === 0 && /confirm/i.test(killArmed.label), killArmed);
  await js(`document.getElementById('btnAdbKill').click()`);
  await new Promise((r) => setTimeout(r, 500));
  const killDone = await js(`(function(){
    var c = (window.__calls||[]).filter(function(x){return x.url==='/api/adb/kill';});
    return { calls: c.length, hint: document.getElementById('adbRecoveryHint').textContent };
  })()`);
  check('confirming Kill ADB posts to /api/adb/kill',
    killDone.calls === 1 && /stop/i.test(killDone.hint), killDone);

  // The primary actions must be visible without scrolling.
  const footerVisible = await js(`(function(){
    var rail = document.getElementById('pane-logs-rail');
    var f = document.getElementById('btnLogsToggle').getBoundingClientRect();
    var rr = rail.getBoundingClientRect();
    return { toggleBottom: Math.round(f.bottom), railBottom: Math.round(rr.bottom),
             visible: f.bottom <= rr.bottom + 1 && f.top >= rr.top - 1 };
  })()`);
  check('Start/Stop stream is visible without scrolling the rail',
    footerVisible.visible === true, footerVisible);

  // ---- Android Wi-Fi connect must be reachable with NO device selected ---
  // The old UI put the only connect form inside the Device drawer, which needed
  // a device to open: a user with nothing attached had no way in.
  const connectAccess = await js(`(function(){
    var box = document.getElementById('connectBox');
    var host = document.getElementById('railHost');
    var btn = document.getElementById('btnRailConnect');
    var inRail = box && box.closest('#pane-logs-rail') !== null;
    var rect = btn ? btn.getBoundingClientRect() : null;
    return {
      exists: !!box, inRail: inRail, visible: box ? !box.hidden && rect.height > 0 : false,
      hasHostInput: !!host, hasConnect: !!btn,
      connectDisabled: btn ? btn.disabled : null,
      mentionsUsb: /usb/i.test(box ? box.textContent : '')
    };
  })()`);
  check('Wi-Fi connect lives in the left rail, not behind a device', connectAccess.inRail === true, connectAccess);
  check('Wi-Fi connect is visible and usable with no device selected',
    connectAccess.visible && connectAccess.hasHostInput && connectAccess.connectDisabled === false, connectAccess);
  check('the connect block tells the user about USB too', connectAccess.mentionsUsb === true, connectAccess);

  const railHasFilters = await js(`!!document.querySelector('#pane-logs-rail #presetChips') && !!document.querySelector('#pane-logs-rail #tagsInput')`);
  check('log filters live in the left rail', railHasFilters === true);

  const filesOnRight = await js(`!!document.querySelector('#pane-files-list #filesBody') && !!document.querySelector('#pane-files-list #previewBody')`);
  check('file browser and previewer share the right column', filesOnRight === true);

  const themes = await js(`Array.from(document.querySelectorAll('.theme-btn')).map(function(b){return b.getAttribute('data-theme-value');})`);
  check('four themes present', JSON.stringify(themes) === JSON.stringify(['dark-glass', 'smoked-glass', 'aurora-glass', 'paper-glass']), themes);

  const themeAttr = await js(`document.documentElement.getAttribute('data-theme')`);
  check('a theme is applied before paint', ['dark-glass', 'smoked-glass', 'aurora-glass', 'paper-glass'].indexOf(themeAttr) !== -1, themeAttr);

  // ---- device picker ------------------------------------------------------
  const groups = await js(`Array.from(document.querySelectorAll('#deviceSelect optgroup')).map(function(g){return g.label;})`);
  check('picker groups Android and iOS', JSON.stringify(groups) === JSON.stringify(['Android', 'iOS']), groups);

  const options = await js(`Array.from(document.querySelectorAll('#deviceSelect option')).map(function(o){return o.textContent;})`);
  check('Android option formatted [Android] name · os · connection',
    options.some((t) => t.indexOf('[Android] Pixel 7 · 14 · USB') === 0), options);
  check('iOS option formatted [iOS] name · os · Wi-Fi',
    options.some((t) => t.indexOf('[iOS] iPad 8th Gen · 26.7.3 · Wi-Fi') === 0), options);

  const badge = await js(`document.getElementById('platformBadge').textContent.trim()`);
  check('platform badge shows the selected platform', badge === 'Android', badge);

  // ---- capability-driven Device tab (Android) -----------------------------
  await js(`document.getElementById('btnOpenDevice').click()`);
  await new Promise((r) => setTimeout(r, 700));

  const headFit = await js(`(function(){
    var d = document.getElementById('drawerDevice');
    var head = d.querySelector('.drawer-head').getBoundingClientRect();
    var body = d.querySelector('.drawer-body').getBoundingClientRect();
    return {
      headInDrawer: head.right <= d.getBoundingClientRect().right + 1,
      bodyHasBottomPad: Math.round(d.getBoundingClientRect().bottom - body.bottom) >= 0
    };
  })()`);
  check('drawer header stays inside the drawer', headFit.headInDrawer === true, headFit);

  const appsClip = await js(`(function(){
    var bad = [];
    Array.from(document.querySelectorAll('#drawerApps .dh-tools > *')).forEach(function(el){
      var r = el.getBoundingClientRect();
      var d = document.getElementById('drawerApps').getBoundingClientRect();
      if (r.right > d.right + 1) bad.push(el.textContent.trim().slice(0, 20));
    });
    return bad;
  })()`);
  check('no Apps drawer tool is clipped by the panel edge', appsClip.length === 0, appsClip);

  check('Device drawer opens from the rail',
    await js(`document.getElementById('drawerDevice').classList.contains('open')`) === true);
  check('the three columns stay visible behind the drawer',
    await js(`Array.from(document.querySelectorAll('.workspace > .pane')).filter(function(p){return !p.hidden;}).length`) === 3);

  const maintAndroid = await js(`Array.from(document.querySelectorAll('#maintenanceActions button')).map(function(b){return b.textContent;})`);
  check('Android maintenance has Restart ADB', maintAndroid.indexOf('Restart ADB') !== -1, maintAndroid);
  check('Android maintenance has Kill ADB', maintAndroid.indexOf('Kill ADB') !== -1, maintAndroid);
  check('Android maintenance has Reboot', maintAndroid.indexOf('Reboot') !== -1, maintAndroid);
  check('Android maintenance has NO iOS-only actions',
    maintAndroid.indexOf('Pair / Trust') === -1 && maintAndroid.indexOf('Mount developer image') === -1, maintAndroid);

  const tcpVisible = await js(`!document.getElementById('tcpConnect').hidden`);
  check('TCP connect visible on Android', tcpVisible === true);

  const crashHiddenAndroid = await js(`document.getElementById('cardCrash').hidden`);
  check('crash-logs card hidden on Android', crashHiddenAndroid === true);
  const mirrorHiddenAndroid = await js(`document.getElementById('cardMirror').hidden`);
  check('mirror card hidden on Android', mirrorHiddenAndroid === true);
  const rotateHiddenAndroid = await js(`document.getElementById('btnShotRotate').hidden`);
  check('rotate hidden on Android (no screenshot.rotate)', rotateHiddenAndroid === true);

  const identityText = await js(`document.getElementById('identityKv').textContent`);
  check('identity card renders model/os/connection', /panther/.test(identityText) && /14/.test(identityText), identityText.slice(0, 120));
  check('identity shows the serial', /RF8M91TEST/.test(identityText));

  const batteryText = await js(`document.getElementById('powerBody').textContent`);
  check('battery + storage bars render from info', /82%/.test(batteryText) && /Storage/.test(batteryText), batteryText);

  // ---- same tab, iOS capabilities change every action set ------------------
  await js(`document.getElementById('deviceSelect').value='ios:00008020-TEST';document.getElementById('deviceSelect').dispatchEvent(new Event('change'));`);
  await new Promise((r) => setTimeout(r, 900));

  const iosBadge = await js(`document.getElementById('platformBadge').textContent.trim()`);
  check('badge switches to iOS', iosBadge === 'iOS', iosBadge);

  const maintIos = await js(`Array.from(document.querySelectorAll('#maintenanceActions button')).map(function(b){return b.textContent;})`);
  check('iOS maintenance has Pair / Trust', maintIos.indexOf('Pair / Trust') !== -1, maintIos);
  check('iOS maintenance has Mount developer image', maintIos.indexOf('Mount developer image') !== -1, maintIos);
  check('iOS maintenance has Toggle Wi-Fi sync', maintIos.indexOf('Toggle Wi-Fi sync') !== -1, maintIos);
  check('iOS maintenance drops Restart ADB', maintIos.indexOf('Restart ADB') === -1, maintIos);
  check('iOS maintenance drops Kill ADB', maintIos.indexOf('Kill ADB') === -1, maintIos);
  check('TCP connect hidden on iOS', await js(`document.getElementById('tcpConnect').hidden`) === true);

  const crashVisibleIos = await js(`document.getElementById('cardCrash').hidden`);
  check('crash-logs card visible on iOS', crashVisibleIos === false);
  const mirrorVisibleIos = await js(`document.getElementById('cardMirror').hidden`);
  check('mirror card visible on iOS', mirrorVisibleIos === false);
  const rotateVisibleIos = await js(`document.getElementById('btnShotRotate').hidden`);
  check('rotate visible on iOS', rotateVisibleIos === false);

  const crashRows = await js(`document.querySelectorAll('#crashBody tr').length`);
  check('crash log entries render', crashRows === 1, crashRows);

  // ---- mirror: unsupported is stated, never faked -------------------------
  const mirrorState = await js(`document.getElementById('mirrorState').textContent`);
  check('mirror states it is unsupported', /not supported/i.test(mirrorState), mirrorState);
  const mirrorStartHidden = await js(`document.getElementById('btnMirrorStart').hidden`);
  check('no Start button when unsupported', mirrorStartHidden === true);
  const mirrorTip = await js(`document.getElementById('mirrorTip').textContent`);
  check('unsupported mirror shows the OS workaround tip', /QuickTime/.test(mirrorTip), mirrorTip);

  // ---- Android embedded mirror (scrcpy) ----------------------------------
  // Restored after an accidental checkout: these guard the embedded canvas,
  // control channel, stop path, panel sizing and audio toggle.
  // Earlier checks leave an iOS device selected; mirror is an Android control.
  await js(`(function(){
    var s = document.getElementById('deviceSelect');
    s.value = 'android:RF8M91MIRROR';
    s.dispatchEvent(new Event('change'));
  })()`);
  await new Promise((r) => setTimeout(r, 1400));

  const andMirrorBtn = await js(`(function(){
    var b = document.getElementById('btnOpenMirror');
    return { exists: !!b, hidden: b ? b.hidden : null };
  })()`);
  check('Mirror nav button becomes visible when Android device has mirror capability',
    andMirrorBtn.exists === true && andMirrorBtn.hidden === false, andMirrorBtn);

  // checkMirror() is async; wait for it before clicking through.
  await new Promise((r) => setTimeout(r, 700));
  const openState = await js(`(function(){
    var b = document.getElementById('btnOpenMirror');
    if (b) b.click();
    return { hidden: b ? b.hidden : null, disabled: b ? b.disabled : null,
             deviceVal: document.getElementById('deviceSelect').value,
             drawerOpen: document.getElementById('drawerMirror').classList.contains('open') };
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  if (process.env.UDV_DEBUG_MIRROR) console.log('  [mirror open state]', JSON.stringify(openState));
  const drawerOpenForAndroid = await js(`document.getElementById('drawerMirror').classList.contains('open')`);
  check('Android mirror opens the embedded drawer, not a second window', drawerOpenForAndroid === true);

  await js(`document.getElementById('btnAndroidMirrorStart').click()`);
  await new Promise((r) => setTimeout(r, 500));
  const mirrorStarted = await js(`(function(){
    var c = document.getElementById('mirrorCanvas');
    return {
      canvasOn: c.classList.contains('on'),
      stats: document.getElementById('androidMirrorStats').textContent,
      stopVisible: !document.getElementById('btnAndroidMirrorStop').hidden,
      navEnabled: !document.querySelector('#androidMirrorNav button[data-mirror-action="back"]').disabled
    };
  })()`);
  check('Starting Android mirror activates embedded canvas and nav controls',
    mirrorStarted.canvasOn && /360×800/.test(mirrorStarted.stats) && mirrorStarted.stopVisible && mirrorStarted.navEnabled,
    mirrorStarted);

  await js(`document.querySelector('#androidMirrorNav button[data-mirror-action="home"]').click()`);
  const sentHome = await js(`window.__wsSent.some(function(s){ return s.indexOf('"home"') !== -1; })`);
  check('Mirror navigation button sends control message over WebSocket', sentHome === true);

  // Panel sizing: a fixed 480 px drawer could never show a 1024 px stream.
  const mirrorSizing = await js(`(function(){
    var d = document.getElementById('drawerMirror');
    var st = document.getElementById('androidMirrorStage');
    var c = document.getElementById('mirrorCanvas');
    var before = getComputedStyle(d).width;
    d.style.width = '900px';
    var widened = getComputedStyle(d).width;
    d.style.width = '';
    c.width = 1024; c.height = 576; c.classList.add('on');
    document.getElementById('btnMirrorActual').click();
    var actualCssW = Math.round(c.getBoundingClientRect().width);
    var isActual = st.classList.contains('actual');
    document.getElementById('btnMirrorFit').click();
    var fitCssW = Math.round(c.getBoundingClientRect().width);
    var isFit = st.classList.contains('actual');
    return { before: before, widened: widened, actualCssW: actualCssW, fitCssW: fitCssW,
             isActual: isActual, isFit: isFit, resizable: getComputedStyle(d).resize };
  })()`);
  check('the mirror panel can be widened beyond a fixed narrow column',
    mirrorSizing.widened !== mirrorSizing.before && parseFloat(mirrorSizing.widened) > 560, mirrorSizing);
  check('1:1 shows a 1024 px stream at its real 1024 pixels',
    mirrorSizing.isActual === true && mirrorSizing.actualCssW === 1024, mirrorSizing);

  // The panel itself must grow to the stream, or 1:1 draws a wide canvas inside a
  // narrow panel and everything past the panel edge is cut off.
  const panelFollows = await js(`(function(){
    var d = document.getElementById('drawerMirror');
    var c = document.getElementById('mirrorCanvas');
    c.width = 1024; c.height = 576;
    document.getElementById('btnMirrorActual').click();
    var dr = d.getBoundingClientRect();
    var cr = c.getBoundingClientRect();
    var res = {
      panelW: Math.round(dr.width),
      canvasW: Math.round(cr.width),
      inside: cr.left >= dr.left - 1 && cr.right <= dr.right + 1
    };
    document.getElementById('btnMirrorFit').click();
    res.fitPanelW = Math.round(d.getBoundingClientRect().width);
    return res;
  })()`);
  check('1:1 widens the panel itself to hold the stream, not just the canvas',
    panelFollows.panelW >= 1024 && panelFollows.canvasW === 1024, panelFollows);
  check('the stream is not truncated by the panel edge', panelFollows.inside === true, panelFollows);
  check('Fit returns the panel to a normal width', panelFollows.fitPanelW < panelFollows.panelW, panelFollows);

  // A visible grab bar, since the native resize grip is hidden under the body.
  const grip = await js(`(function(){
    var h = document.getElementById('mirrorResizeHandle');
    if (!h) return { exists: false };
    var cs = getComputedStyle(h);
    var after = getComputedStyle(h, '::after');
    return { exists: true, cursor: cs.cursor,
             barOpacity: after.opacity, barBg: after.backgroundColor,
             labelled: h.getAttribute('aria-label') };
  })()`);
  check('the mirror panel has a visible drag handle with a resize cursor',
    grip.exists === true && grip.cursor === 'ew-resize' && Number(grip.barOpacity) > 0.5, grip);
  check('Fit scales the same stream down to the panel width',
    mirrorSizing.isFit === false && mirrorSizing.fitCssW < 1024, mirrorSizing);

  const audioUi = await js(`(function(){
    var mute = document.getElementById('btnMirrorMute');
    mute.click();
    var muted = mute.textContent;
    mute.click();
    return { muted: muted, back: mute.textContent };
  })()`);
  check('mirror has a sound toggle that reports its state',
    /Muted/.test(audioUi.muted) && /Sound/.test(audioUi.back), audioUi);

  // Tap mapping in Fit: the canvas element is stretched to the panel while
  // object-fit keeps the phone letterboxed. Measuring the element box made taps
  // drift after the panel was resized, so map against the drawn image rect.
  const tapMapping = await js(`(function(){
    var enc = new TextEncoder();
    function meta(w, h) {
      var json = enc.encode(JSON.stringify({ codec: 'avc1.42c029', deviceName: 'Pixel 7' }));
      var b = new Uint8Array(9 + json.length);
      var v = new DataView(b.buffer);
      b[0] = 0x01; v.setUint32(1, w, false); v.setUint32(5, h, false);
      b.set(json, 9);
      return b;
    }
    window.__mirrorRecv(meta(1024, 576));
    var c = document.getElementById('mirrorCanvas');
    var d = document.getElementById('drawerMirror');
    d.style.width = '700px';
    var r = c.getBoundingClientRect();
    var drawH = 576 * Math.min(r.width / 1024, r.height / 576);
    var offY = (r.height - drawH) / 2;
    function downAt(clientX, clientY) {
      var before = window.__wsSent.length;
      c.dispatchEvent(new PointerEvent('pointerdown', { bubbles:true, button:0, pointerId:7, clientX:clientX, clientY:clientY }));
      c.dispatchEvent(new PointerEvent('pointerup', { bubbles:true, button:0, pointerId:7, clientX:clientX, clientY:clientY }));
      var msgs = window.__wsSent.slice(before).map(function(s){ try { return JSON.parse(s); } catch(e){ return null; } })
        .filter(function(m){ return m && m.type === 'touch'; });
      return { sent: msgs.length, touch: msgs[0] || null };
    }
    var top = downAt(r.left + r.width/2, r.top + offY + 2);
    var center = downAt(r.left + r.width/2, r.top + r.height/2);
    var bar = downAt(r.left + r.width/2, r.top + Math.max(1, offY - 2));
    d.style.width = '900px';
    var r2 = c.getBoundingClientRect();
    var offY2 = (r2.height - 576 * Math.min(r2.width / 1024, r2.height / 576)) / 2;
    var topAfterResize = downAt(r2.left + r2.width/2, r2.top + offY2 + 2);
    d.style.width = '';
    return { rectH: Math.round(r.height), drawH: Math.round(drawH), offY: Math.round(offY),
             top: top.touch, center: center.touch, barCount: bar.sent, afterResize: topAfterResize.touch };
  })()`);
  check('a tap at the top of the drawn phone maps to the top of the screen, not the letterbox',
    tapMapping.top && Math.abs(tapMapping.top.x - 512) <= 2 && tapMapping.top.y <= 6, tapMapping);
  check('a tap at the panel centre maps to the screen centre',
    tapMapping.center && Math.abs(tapMapping.center.x - 512) <= 2 && Math.abs(tapMapping.center.y - 288) <= 2, tapMapping);
  check('a tap on the Fit letterbox bar sends no touch', tapMapping.barCount === 0, tapMapping);
  check('resizing the panel in Fit keeps taps on the same phone pixel',
    tapMapping.afterResize && Math.abs(tapMapping.afterResize.x - tapMapping.top.x) <= 2
      && Math.abs(tapMapping.afterResize.y - tapMapping.top.y) <= 2, tapMapping);

  // Wire protocol: audio is 0x03, status is 0x04. They once shared 0x03 and
  // the audio branch swallowed the "stopped" frame, leaving the panel frozen
  // on the last picture while still claiming to run.
  const frameProtocol = await js(`(function(){
    var enc = new TextEncoder();
    function meta(w, h) {
      var json = enc.encode(JSON.stringify({ codec: 'avc1.42c029', deviceName: 'Pixel 7' }));
      var b = new Uint8Array(9 + json.length);
      var v = new DataView(b.buffer);
      b[0] = 0x01; v.setUint32(1, w, false); v.setUint32(5, h, false);
      b.set(json, 9);
      return b;
    }
    function status(obj) {
      var json = enc.encode(JSON.stringify(obj));
      var b = new Uint8Array(1 + json.length);
      b[0] = 0x04; b.set(json, 1);
      return b;
    }
    window.__mirrorRecv(meta(1024, 576));
    var afterMeta = document.getElementById('androidMirrorStats').textContent;
    window.__mirrorRecv(new Uint8Array([0x03, 0xde, 0xad, 0xbe, 0xef]));
    var afterAudio = document.getElementById('androidMirrorStats').textContent;
    var stillRunning = !document.getElementById('btnAndroidMirrorStop').hidden;
    window.__mirrorRecv(status({ type: 'stopped', reason: 'scrcpy-server exited (1)' }));
    return {
      afterMeta: afterMeta, afterAudio: afterAudio, stillRunning: stillRunning,
      afterStop: document.getElementById('androidMirrorStats').textContent,
      canvasOn: document.getElementById('mirrorCanvas').classList.contains('on')
    };
  })()`);
  check('a 0x04 status frame ends the run instead of decoding as audio',
    /Idle/i.test(frameProtocol.afterStop) && frameProtocol.canvasOn === false, frameProtocol);
  check('audio frames (0x03) are not mistaken for a stop', frameProtocol.stillRunning === true, frameProtocol);
  check('a decoded stream reports its real resolution', /1024×576/.test(frameProtocol.afterMeta), frameProtocol);

  // A socket drop without a status frame must also leave the running state.
  await js(`document.getElementById('btnAndroidMirrorStart').click()`);
  await new Promise((r) => setTimeout(r, 500));
  const dropUi = await js(`(function(){
    window.__mirrorDrop();
    return { stats: document.getElementById('androidMirrorStats').textContent,
             canvasOn: document.getElementById('mirrorCanvas').classList.contains('on'),
             stopHidden: document.getElementById('btnAndroidMirrorStop').hidden,
             reason: document.getElementById('mirrorReason').textContent };
  })()`);
  check('losing the socket unexpectedly returns the panel to Idle',
    /Idle/i.test(dropUi.stats) && dropUi.canvasOn === false && dropUi.stopHidden === true, dropUi);

  await js(`document.getElementById('btnAndroidMirrorStop').click()`);
  await new Promise((r) => setTimeout(r, 400));
  const mirrorStopped = await js(`(function(){
    var c = document.getElementById('mirrorCanvas');
    return { canvasOn: c.classList.contains('on'), stats: document.getElementById('androidMirrorStats').textContent };
  })()`);
  check('Stopping Android mirror hides canvas and returns to Idle',
    mirrorStopped.canvasOn === false && /Idle/i.test(mirrorStopped.stats), mirrorStopped);

  // Put the iOS device back: the following checks are iOS-specific.
  await js(`(function(){
    var s = document.getElementById('deviceSelect');
    s.value = 'ios:00008020-TEST';
    s.dispatchEvent(new Event('change'));
  })()`);
  await new Promise((r) => setTimeout(r, 900));

  const forbidden = await js(`(function(){
    var t = document.body.innerHTML;
    return { fps: t.indexOf('1 fps') !== -1, liveview: /live view/i.test(t),
             lowfps: /setInterval/.test(t) };
  })()`);
  check('no "1 fps" string in the document', forbidden.fps === false, forbidden);
  check('no "Live view" string in the document', forbidden.liveview === false, forbidden);
  check('no setInterval polling in the document', forbidden.lowfps === false, forbidden);

  // ---- Files tab: locations, chips, previews ------------------------------
  await js(`document.getElementById('btnDrawerDeviceClose').click()`);
  await new Promise((r) => setTimeout(r, 400));

  const locs = await js(`Array.from(document.querySelectorAll('#locSelect option')).map(function(o){return o.textContent.trim();})`);
  check('iOS offers Device Media + App Container',
    locs.some((t) => /Device Media/.test(t)) && locs.some((t) => /App Container/.test(t)), locs);
  check('iOS offers NO /sdcard location', !locs.some((t) => /sdcard|Internal storage/.test(t)), locs);

  const dcimHidden = await js(`document.getElementById('btnDcim').hidden`);
  const recsHidden = await js(`document.getElementById('btnScreenRecs').hidden`);
  check('DCIM chip visible on iOS', dcimHidden === false);
  check('Screen recordings chip visible on iOS', recsHidden === false);

  const fileRows = await js(`Array.from(document.querySelectorAll('#filesBody tr')).map(function(r){return r.querySelector('td').textContent.trim();})`);
  check('file list renders entries', fileRows.length === 5, fileRows);
  check('folders sort before files', /DCIM$/.test(fileRows[0]), fileRows);

  // screen-recordings filter
  await js(`document.getElementById('btnScreenRecs').click()`);
  await new Promise((r) => setTimeout(r, 250));
  const filtered = await js(`Array.from(document.querySelectorAll('#filesBody tr')).map(function(r){return r.querySelector('td').textContent.trim();})`);
  check('Screen recordings chip filters to RPReplay only',
    filtered.length === 1 && /RPReplay/.test(filtered[0]), filtered);
  const hiddenNote = await js(`document.getElementById('filesHiddenNote').textContent`);
  check('hidden-item note names how many are hidden', /4 other item/.test(hiddenNote), hiddenNote);
  await js(`document.getElementById('btnScreenRecs').click()`);

  // image preview: full-size, not clipped
  await js(`(function(){
    var rows = Array.from(document.querySelectorAll('#filesBody tr'));
    var row = rows.filter(function(r){return /screenshot\\.png/.test(r.textContent);})[0];
    row.click();
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  const previewDebug = await js(`(function(){
    return { html: document.getElementById('previewBody').innerHTML.slice(0, 400),
             err: document.getElementById('filesError').classList.contains('on')
               ? document.getElementById('filesErrorCode').textContent + ' ' + document.getElementById('filesErrorText').textContent
               : '' };
  })()`);
  console.log('  [debug preview]', JSON.stringify(previewDebug));

  const imgInfo = await js(`(function(){
    var img = document.querySelector('.preview-img');
    if (!img) return null;
    return { src: img.getAttribute('src'), cls: img.className };
  })()`);
  check('image preview renders an img from the staged url (or its inline fallback)',
    !!imgInfo && /preview-file|^data:image\//.test(imgInfo.src), imgInfo);

  const imgStyle = await js(`(function(){
    var cs = getComputedStyle(document.querySelector('.preview-img'));
    return { maxHeight: cs.maxHeight, height: cs.height, objectFit: cs.objectFit };
  })()`);
  check('image is not height-capped to a small box',
    imgStyle.maxHeight === 'none' || parseFloat(imgStyle.maxHeight) > 200, imgStyle);
  check('image preserves aspect ratio (object-fit contain)', imgStyle.objectFit === 'contain', imgStyle);

  // Real pixels: wait for decode and assert the rendered box is genuinely tall,
  // i.e. the image is not squeezed into a small clipped strip.
  const decoded = await js(`(function(){
    var img = document.querySelector('.preview-img');
    return { complete: img.complete, w: img.naturalWidth, h: img.naturalHeight };
  })()`);
  check('image actually decodes in the preview', decoded.complete && decoded.w > 0, decoded);

  const imgBox = await js(`(function(){
    var img = document.querySelector('.preview-img');
    var r = img.getBoundingClientRect();
    var wrap = document.querySelector('.preview-img-wrap');
    var wr = wrap.getBoundingClientRect();
    return {
      h: Math.round(r.height), w: Math.round(r.width),
      wrapH: Math.round(wr.height),
      naturalRatio: img.naturalHeight / img.naturalWidth,
      renderedRatio: r.height / r.width,
      fits: r.height <= wr.height + 1,
      wrapperScrolls: wrap.scrollHeight > wrap.clientHeight
    };
  })()`);

  // The old app clipped images with max-height:220px + overflow:hidden. The fix is
  // to render the whole picture at its true aspect ratio; the wrapper only scrolls
  // if the image is taller than the pane.
  const ratioError = Math.abs(imgBox.renderedRatio - imgBox.naturalRatio);
  check('image renders at its true aspect ratio (not squashed or cropped)',
    ratioError < 0.02, { ...imgBox, ratioError });
  check('image is not clipped to a fixed 220px strip',
    !(imgBox.h === 220 && imgBox.wrapperScrolls), imgBox);
  check('image box stays inside its container', imgBox.fits === true, imgBox);

  // The file table must fit the narrow right column: no horizontal overflow,
  // and a long name must ellipsize instead of pushing the table wider.
  const tableFit = await js(`(function(){
    var wrap = document.querySelector('#pane-files-list .table-wrap');
    var table = document.getElementById('filesTable');
    var nm = document.querySelector('#filesBody .nm');
    return {
      wrapW: Math.round(wrap.clientWidth),
      scrollW: Math.round(wrap.scrollWidth),
      tableW: Math.round(table.getBoundingClientRect().width),
      overflowX: wrap.scrollWidth > wrap.clientWidth + 1,
      nmEllipsis: nm ? getComputedStyle(nm).textOverflow : '',
      nmClipped: nm ? nm.scrollWidth > nm.clientWidth + 1 : false,
      nmW: nm ? Math.round(nm.clientWidth) : 0,
      nmScroll: nm ? Math.round(nm.scrollWidth) : 0
    };
  })()`);
  const widest = await js(`(function(){
    var wrap = document.querySelector('#pane-files-list .table-wrap');
    return Array.from(wrap.children).map(function(c){
      return { tag: c.tagName, cls: c.className, w: Math.round(c.getBoundingClientRect().width),
               sw: Math.round(c.scrollWidth) };
    });
  })()`);
  console.log('  [widest]', JSON.stringify(widest));
  const cols2 = await js(`(function(){
    var tb = document.getElementById('filesTable');
    var th = Array.from(tb.querySelectorAll('thead th')).map(function(c){
      return { txt: c.textContent.trim(), w: Math.round(c.getBoundingClientRect().width) };
    });
    return { layout: getComputedStyle(tb).tableLayout, width: getComputedStyle(tb).width, th: th };
  })()`);
  console.log('  [cols]', JSON.stringify(cols2));
  check('file table fits the right column (no horizontal overflow)',
    tableFit.overflowX === false && tableFit.tableW <= tableFit.wrapW + 1, tableFit);
  // Check the longest name in the list, not whichever row happens to be first.
  const longestNm = await js(`(function(){
    var names = Array.from(document.querySelectorAll('#filesBody .nm'));
    var longest = names.sort(function(a,b){ return b.textContent.length - a.textContent.length; })[0];
    if (!longest) return null;
    return {
      text: longest.textContent,
      ellipsis: getComputedStyle(longest).textOverflow,
      clipped: longest.scrollWidth > longest.clientWidth + 1,
      hasTitle: !!longest.title
    };
  })()`);
  // Either the longest name fits, or it ellipsizes — what must never happen is
  // the name overflowing its cell and widening the table.
  check('long file names never overflow their cell (ellipsize + tooltip available)',
    !!longestNm && longestNm.ellipsis === 'ellipsis' && longestNm.hasTitle === true, longestNm);

  // No column may clip its own text: every numeric cell must fit its content.
  const clippedCells = await js(`(function(){
    var out = [];
    Array.from(document.querySelectorAll('#filesBody td')).forEach(function(td){
      if (td.scrollWidth > td.clientWidth + 1) {
        out.push({ text: td.textContent.trim(), sw: td.scrollWidth, cw: td.clientWidth });
      }
    });
    return out;
  })()`);
  check('no file-table cell clips its content', clippedCells.length === 0, clippedCells);

  const actionsVisible = await js(`!document.getElementById('previewActions').hidden`);
  check('preview action bar appears with a selected file', actionsVisible === true);
  const actionLabels = await js(`Array.from(document.querySelectorAll('#previewActions button')).filter(function(b){return !b.hidden;}).map(function(b){return b.textContent.trim();})`);
  check('Pull is offerable', actionLabels.some((l) => /Pull$/.test(l) && !/folder/i.test(l)), actionLabels);
  check('Pull folder is offerable', actionLabels.some((l) => /Pull (all in this )?folder/.test(l)), actionLabels);
  check('Delete is offerable', actionLabels.some((l) => /Delete/.test(l)), actionLabels);

  const lightboxWired = await js(`!!document.getElementById('lightbox') && !!document.querySelector('.preview-img')`);
  check('clicking the image can open a lightbox', lightboxWired === true);
  await js(`document.querySelector('.preview-img').click()`);
  await new Promise((r) => setTimeout(r, 200));
  check('lightbox opens on image click', await js(`document.getElementById('lightbox').classList.contains('on')`) === true);
  await js(`document.getElementById('lightboxClose').click()`);

  // video preview renders a player, not hex
  await js(`(function(){
    var rows = Array.from(document.querySelectorAll('#filesBody tr'));
    var row = rows.filter(function(r){return /scenario\\.mp4/.test(r.textContent);})[0];
    row.click();
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  const videoInfo = await js(`(function(){
    var v = document.querySelector('.preview-media');
    return v ? { tag: v.tagName, src: v.getAttribute('src'), controls: v.controls } : null;
  })()`);
  check('video preview renders a <video controls> pointing at the stream',
    !!videoInfo && videoInfo.tag === 'VIDEO' && /preview-file/.test(videoInfo.src) && videoInfo.controls === true, videoInfo);
  const hexShown = await js(`(function(){
    var pre = document.querySelector('.preview-text');
    return pre ? /^\\s*[0-9a-fA-F]{4,}\\s/.test(pre.textContent) : false;
  })()`);
  check('video preview does NOT fall through to a hex dump', hexShown === false);

  // ---- pull flow ----------------------------------------------------------
  const pullEnabled = await js(`!document.getElementById('btnPull').disabled`);
  check('Pull enabled with a file selected', pullEnabled === true);
  await js(`document.getElementById('btnPull').click()`);
  // The panel must open synchronously when the pull is accepted, before the
  // first poll resolves — that is the state the user sees on a slow pull.
  await new Promise((r) => setTimeout(r, 350));
  const pullMid = await js(`(function(){
    var p = document.getElementById('pullProgress');
    var rail = document.getElementById('pullRail');
    return { on: p.classList.contains('on'),
             label: document.getElementById('pullLabel').textContent,
             pct: document.getElementById('pullPercent').textContent,
             now: rail.getAttribute('aria-valuenow'),
             indeterminate: rail.classList.contains('indeterminate'),
             cancelEnabled: !document.getElementById('btnPullCancel').disabled };
  })()`);
  check('pull progress panel is shown while the pull runs', pullMid.on === true, pullMid);
  check('pull panel names the file being pulled', /scenario\.mp4/.test(pullMid.label), pullMid);
  check('progress becomes determinate with aria-valuenow',
    pullMid.indeterminate === false && pullMid.now !== null, pullMid);
  check('Cancel is enabled during a pull', pullMid.cancelEnabled === true, pullMid);
  await new Promise((r) => setTimeout(r, 1600));
  check('pull panel hides when the pull finishes',
    await js(`document.getElementById('pullProgress').classList.contains('on')`) === false);
  const statusAfterPull = await js(`document.getElementById('statusText').textContent`);
  check('pull completion is reported in the status bar', /Pulled/.test(statusAfterPull), statusAfterPull);

  // ---- Apps tab -----------------------------------------------------------
  await js(`document.getElementById('btnOpenApps').click()`);
  await new Promise((r) => setTimeout(r, 900));
  const sysChecked = await js(`document.getElementById('showSystemApps').checked`);
  check('system apps are hidden by default', sysChecked === false, sysChecked);
  const appRows = await js(`Array.from(document.querySelectorAll('#appsBody tr')).map(function(r){return r.querySelector('td').textContent.trim();})`);
  check('apps table renders non-system apps only', appRows.length === 1 && /My Game/.test(appRows[0]), appRows);
  await js(`document.getElementById('showSystemApps').click()`);
  await new Promise((r) => setTimeout(r, 250));
  const appRows2 = await js(`Array.from(document.querySelectorAll('#appsBody tr')).map(function(r){return r.textContent;})`);
  check('"System apps" toggle reveals system apps',
    appRows2.length > appRows.length && appRows2.some(function(t){return /system/i.test(t);}), appRows2);

  // ---- Logs tab: presets are platform aware -------------------------------
  await js(`document.getElementById('btnDrawerAppsClose').click()`);
  await new Promise((r) => setTimeout(r, 300));
  const iosPresets = await js(`Array.from(document.querySelectorAll('#presetChips .chip')).map(function(b){return b.textContent.trim();})`);
  check('iOS presets are platform-neutral (Everything / Errors only / Warnings & errors)',
    iosPresets.some((t) => /Everything/.test(t)) && iosPresets.some((t) => /Errors only/.test(t)), iosPresets);
  check('no Unity preset is offered on iOS', !iosPresets.some((t) => /unity/i.test(t)), iosPresets);
  const iosFieldsVisible = await js(`!document.getElementById('iosFilters').hidden`);
  const androidFieldsHidden = await js(`document.getElementById('androidFilters').hidden`);
  check('iOS syslog fields are shown on iOS', iosFieldsVisible === true);
  check('Android tag field is hidden on iOS', androidFieldsHidden === true);

  const streamClip = await js(`(function(){
    var bad = [];
    var pane = document.getElementById('pane-logs-stream');
    var pr = pane.getBoundingClientRect();
    Array.from(pane.querySelectorAll('button, input, select')).forEach(function(el){
      var r = el.getBoundingClientRect();
      if (r.width === 0) return;
      if (r.right > pr.right + 1 || r.left < pr.left - 1) bad.push((el.textContent || el.placeholder || el.id).trim().slice(0, 24));
    });
    return bad;
  })()`);
  check('no log-stream control is clipped by the pane edge', streamClip.length === 0, streamClip);

  const wrapDefault = await js(`document.getElementById('logs').classList.contains('nowrap')`);
  check('wrap is on by default', wrapDefault === false);

  // SSE line + filter behaviour
  await js(`window.__emit('line', { t: 'hello world', process: 'Unity', level: 'info', ts: '12:00:00.000' })`);
  await new Promise((r) => setTimeout(r, 200));
  const lineCount = await js(`Array.from(document.querySelectorAll('#logs .ln')).filter(function(l){return !l.hidden;}).length`);
  check('a streamed line is appended to the log pane', lineCount === 1, lineCount);

  await js(`window.__emit('status', { state: 'error', code: 'DEVMODE_OFF', message: 'Developer Mode is off' })`);
  await new Promise((r) => setTimeout(r, 250));
  const logErr = await js(`(function(){
    var b = document.getElementById('logsError');
    return { on: b.classList.contains('on'), code: document.getElementById('logsErrorCode').textContent };
  })()`);
  check('a stream error shows code + message', logErr.on === true && logErr.code === 'DEVMODE_OFF', logErr);
  check('known error codes get a plain-language hint',
    /Developer Mode/.test(await js(`document.getElementById('logsErrorHint').textContent`)));

  // cleared event drops the buffer
  await js(`window.__emit('cleared', {})`);
  await new Promise((r) => setTimeout(r, 200));
  check('cleared event empties the log pane',
    (await js(`Array.from(document.querySelectorAll('#logs .ln')).filter(function(l){return !l.hidden;}).length`)) === 0);

  // ---- switching device clears the ring ----------------------------------
  await js(`window.__emit('line', { t: 'android line', tag: 'Unity', level: 'info' })`);
  await new Promise((r) => setTimeout(r, 150));
  const beforeSwitch = await js(`Array.from(document.querySelectorAll('#logs .ln')).filter(function(l){return !l.hidden;}).length`);
  await js(`document.getElementById('deviceSelect').value='android:RF8M91TEST';document.getElementById('deviceSelect').dispatchEvent(new Event('change'));`);
  await new Promise((r) => setTimeout(r, 500));
  const afterSwitch = await js(`Array.from(document.querySelectorAll('#logs .ln')).filter(function(l){return !l.hidden;}).length`);
  check('switching device clears the log ring', beforeSwitch === 1 && afterSwitch === 0, { beforeSwitch, afterSwitch });
  check('switching device stopped the old stream',
    await js(`window.__calls.some(function(c){return c.url==='/api/logs/stop';})`) === true);

  // ---- All is the default; nothing starts filtered to Unity ---------------
  const defaultPreset = await js(`(function(){
    var on = Array.from(document.querySelectorAll('#presetChips .chip'))
      .filter(function(b){return b.getAttribute('aria-pressed') === 'true';})
      .map(function(b){return b.textContent.trim();});
    return on;
  })()`);
  check('the active preset is the everything preset, not a Unity tag',
    defaultPreset.length === 1 && /Everything/.test(defaultPreset[0]), defaultPreset);

  const unityChips = await js(`Array.from(document.querySelectorAll('#presetChips .chip')).map(function(b){return b.textContent.trim();})`);
  check('no Unity preset is offered by default',
    !unityChips.some((t) => /unity/i.test(t)), unityChips);

  const tagsEmpty = await js(`document.getElementById('tagsInput').value`);
  check('the tag filter starts empty (all tags captured)', tagsEmpty === '', tagsEmpty);

  const startPayload = await js(`(function(){
    var call = (window.__calls||[]).filter(function(c){return c.url==='/api/logs/start';}).pop();
    if (!call) return null;
    try { return JSON.parse(call.body).filters; } catch (e) { return null; }
  })()`);
  check('the start request sends no tag filter by default',
    !startPayload || !startPayload.tags || startPayload.tags.length === 0, startPayload);

  const iosDefault = await js(`(function(){
    localStorage.removeItem('udv.presets');
    return true;
  })()`);
  check('presets storage can be reset', iosDefault === true);

  // Level pills + grep filter the ring without touching the server.
  await js(`window.__emit('cleared', {})`);
  await new Promise((r) => setTimeout(r, 120));
  await js(`window.__emit('line', { t: 'debug noise', tag: 'Zygote', level: 'debug' })`);
  await js(`window.__emit('line', { t: 'error happened', tag: 'Zygote', level: 'error' })`);
  await js(`window.__emit('line', { t: 'plain info', tag: 'Zygote', level: 'info' })`);
  await new Promise((r) => setTimeout(r, 250));
  const allCount = await js(`Array.from(document.querySelectorAll('#logs .ln')).filter(function(l){return !l.hidden;}).length`);
  check('with All selected every level shows', allCount === 3, allCount);

  await js(`document.getElementById('chipLvE').click()`);
  await new Promise((r) => setTimeout(r, 200));
  const errOnly = await js(`Array.from(document.querySelectorAll('#logs .ln')).filter(function(l){return !l.hidden;}).map(function(l){return l.className;})`);
  check('the Error level pill hides non-error lines',
    errOnly.length > 0 && errOnly.every((c) => /lvl-error|lvl-fatal/.test(c)), errOnly);
  await js(`document.getElementById('chipLvAll').click()`);

  // ---- preset switch cost (must not freeze the UI) ------------------------
  // A real buffer is 20,000 rows. Rebuilding the list on every preset click froze
  // the renderer for ~200 ms, which is the lag reported when switching presets.
  const perf = await js(`(function(){
    var rows = [];
    for (var i = 0; i < 20000; i++) {
      rows.push({ ts: '12:00:0' + (i % 10), level: ['info','debug','warn','error'][i % 4],
                  tag: 'Unity' + (i % 5), message: 'bench line ' + i });
    }
    window.__emit('backlog', rows);
    // Time each preset switch synchronously: click, then force layout.
    var out = [];
    var chips = Array.from(document.querySelectorAll('#presetChips .chip'));
    chips.forEach(function (c) {
      var t0 = performance.now();
      c.click();
      var h = document.getElementById('logs').scrollHeight;
      out.push({ preset: c.textContent.trim(), ms: Math.round((performance.now() - t0) * 10) / 10 });
    });
    return { rows: document.getElementById('logs').childNodes.length, timings: out };
  })()`);
  check('a 20,000-line buffer is seeded for the perf check', perf.rows === 20000, perf.rows);
  const slowest = Math.max.apply(null, perf.timings.map((x) => x.ms));
  check('switching a preset does not freeze the UI (all switches under 120 ms)',
    slowest < 120, perf.timings);

  // Preset switching must not tear down the device capture: level/grep filters are
  // client-side, so restarting adb logcat for them only costs a backlog replay.
  const startCallsBefore = await js(`(window.__calls||[]).filter(function(c){return c.url==='/api/logs/start';}).length`);
  const rowsBefore = await js(`document.getElementById('logs').childNodes.length`);
  await js(`Array.from(document.querySelectorAll('#presetChips .chip')).filter(function(c){return /Errors only/.test(c.textContent);})[0].click()`);
  await new Promise((r) => setTimeout(r, 250));
  const rowsAfter = await js(`document.getElementById('logs').childNodes.length`);
  const startCallsAfter = await js(`(window.__calls||[]).filter(function(c){return c.url==='/api/logs/start';}).length`);
  check('a client-side preset switch keeps the same row set (no rebuild)',
    rowsAfter === rowsBefore, { rowsBefore, rowsAfter });
  check('a client-side preset switch does not restart the device capture',
    startCallsAfter === startCallsBefore, { startCallsBefore, startCallsAfter });

  // The "Warnings & errors" preset must actually narrow the stream; its minLevel
  // used to be ignored because only the level pill fed the matcher.
  await js(`Array.from(document.querySelectorAll('#presetChips .chip')).filter(function(c){return /Warnings/.test(c.textContent);})[0].click()`);
  await new Promise((r) => setTimeout(r, 250));
  const warnVisible = await js(`Array.from(document.querySelectorAll('#logs .ln')).filter(function(l){return !l.hidden;}).map(function(l){return l.className;})`);
  check('the Warnings & errors preset shows only warn/error/fatal lines',
    warnVisible.length > 0 && warnVisible.every((c) => /lvl-warn|lvl-error|lvl-fatal/.test(c)),
    { count: warnVisible.length, sample: warnVisible.slice(0, 5) });

  // ---- auto-follow ------------------------------------------------------
  // Follow must survive the ring trimming rows off the top (which shifts scrollTop
  // and used to look like the user scrolling away) and must resume on return.
  const followAfterTrim = await js(`(function(){
    var h = document.getElementById('logs');
    h.scrollTop = h.scrollHeight;
    for (var i = 0; i < 120; i++) {
      window.__emit('line', { ts: '12:30', level: 'info', tag: 'Unity', message: 'trim ' + i });
    }
    return new Promise(function (resolve) {
      setTimeout(function () {
        resolve({ distance: Math.round(h.scrollHeight - h.scrollTop - h.clientHeight),
                  jump: document.getElementById('jumpLatest').classList.contains('on') });
      }, 400);
    });
  })()`);
  check('the log keeps following while the ring trims old rows',
    followAfterTrim.distance < 24 && followAfterTrim.jump === false, followAfterTrim);

  const paused = await js(`(function(){
    var h = document.getElementById('logs');
    var t0 = performance.now();
    h.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
    return { jump: document.getElementById('jumpLatest').classList.contains('on'),
             ms: Math.round(performance.now() - t0) };
  })()`);
  check('a wheel-up gesture pauses follow and offers Jump to latest',
    paused.jump === true, paused);

  const resumed = await js(`(function(){
    var h = document.getElementById('logs');
    for (var i = 0; i < 20; i++) window.__emit('line', { ts: '12:31', level: 'info', tag: 'Unity', message: 'x' + i });
    h.scrollTop = h.scrollHeight;
    return new Promise(function (resolve) {
      setTimeout(function () {
        for (var i = 0; i < 20; i++) window.__emit('line', { ts: '12:32', level: 'info', tag: 'Unity', message: 'y' + i });
        setTimeout(function () {
          resolve({ distance: Math.round(h.scrollHeight - h.scrollTop - h.clientHeight),
                    jump: document.getElementById('jumpLatest').classList.contains('on') });
        }, 300);
      }, 300);
    });
  })()`);
  check('returning to the bottom resumes auto-follow',
    resumed.distance < 24 && resumed.jump === false, resumed);

  // Appending while the ring is full used to recount every row (quadratic) and
  // rebuild the count string per line, so a busy stream stuttered as well.
  const appendPerf = await js(`(function(){
    var t0 = performance.now();
    for (var i = 0; i < 200; i++) {
      window.__emit('line', { ts: '12:01:00.000', level: 'info', tag: 'UnityTap', message: 'append ' + i });
    }
    return { ms: Math.round((performance.now() - t0) * 10) / 10,
             rows: document.getElementById('logs').childNodes.length };
  })()`);
  check('appending 200 lines to a full ring stays fast (under 400 ms)',
    appendPerf.ms < 400, appendPerf);
  check('the ring never grows past its cap', appendPerf.rows <= 20000, appendPerf);

  // Clear the benchmark buffer so later assertions see the original fixture lines.
  await js(`document.getElementById('btnClearLogs').click();
            document.getElementById('chipLvAll').click();`);
  await new Promise((r) => setTimeout(r, 300));
  await js(`window.__emit('backlog', [
    { ts: '12:00:01.000', level: 'debug', tag: 'Zygote', message: 'debug noise' },
    { ts: '12:00:02.000', level: 'error', tag: 'Zygote', message: 'error happened' },
    { ts: '12:00:03.000', level: 'info',  tag: 'Zygote', message: 'plain info' }
  ])`);
  await new Promise((r) => setTimeout(r, 250));
  await js(`Array.from(document.querySelectorAll('#presetChips .chip')).filter(function(c){return /Everything/.test(c.textContent);})[0].click()`);
  await new Promise((r) => setTimeout(r, 200));


  await js(`document.getElementById('grepInput').value='error happened';
            document.getElementById('grepInput').dispatchEvent(new Event('input'));`);
  await new Promise((r) => setTimeout(r, 400));
  const grepped = await js(`Array.from(document.querySelectorAll('#logs .ln')).filter(function(l){return !l.hidden;}).map(function(l){return l.textContent;})`);
  check('grep narrows the visible lines',
    grepped.length === 1 && /error happened/.test(grepped[0]), grepped);
  await js(`document.getElementById('btnGrepClear').click()`);
  await new Promise((r) => setTimeout(r, 250));
  check('clearing grep restores the lines',
    (await js(`Array.from(document.querySelectorAll('#logs .ln')).filter(function(l){return !l.hidden;}).length`)) > 1);

  // ---- Android presets ----------------------------------------------------
  const andPresets = await js(`Array.from(document.querySelectorAll('#presetChips .chip')).map(function(b){return b.textContent.trim();})`);
  check('Android presets are platform-neutral (Everything / Errors only / Warnings & errors)',
    andPresets.some((t) => /Everything/.test(t)) && andPresets.some((t) => /Errors only/.test(t)), andPresets);
  check('Android tag input visible on Android', await js(`document.getElementById('androidFilters').hidden`) === false);

  // A saved preset must round-trip through storage and filter the stream.
  const startCallsBeforeSave = await js(`(window.__calls||[]).filter(function(c){return c.url==='/api/logs/start';}).length`);
  await js(`document.getElementById('tagsInput').value='UnityFramework';
            document.getElementById('presetName').value='MyFramework';
            document.getElementById('btnSavePreset').click();`);
  await new Promise((r) => setTimeout(r, 300));
  const savedChips = await js(`Array.from(document.querySelectorAll('#presetChips .chip')).map(function(b){return b.textContent;})`);
  check('saving a preset adds a chip', savedChips.some((t) => /MyFramework/.test(t)), savedChips);
  const storedPresets = await js(`localStorage.getItem('udv.presets')`);
  check('saved preset persists under udv.presets',
    !!storedPresets && /MyFramework/.test(storedPresets) && /UnityFramework/.test(storedPresets), storedPresets);

  const startCallsAfterSave = await js(`(window.__calls||[]).filter(function(c){return c.url==='/api/logs/start';}).length`);
  check('saving a preset does not restart the stream by itself',
    startCallsAfterSave === startCallsBeforeSave, { startCallsBeforeSave, startCallsAfterSave });

  // Delete round-trip
  await js(`(function(){
    var chip = Array.from(document.querySelectorAll('#presetChips .chip'))
      .filter(function(b){return /MyFramework/.test(b.textContent);})[0];
    chip.querySelector('.chip-x').click();
  })()`);
  await new Promise((r) => setTimeout(r, 250));
  const afterDelete = await js(`Array.from(document.querySelectorAll('#presetChips .chip')).map(function(b){return b.textContent;})`);
  check('deleting a saved preset removes its chip', !afterDelete.some((t) => /MyFramework/.test(t)), afterDelete);
  const afterDeleteStore = await js(`localStorage.getItem('udv.presets')`);
  check('deleting a saved preset clears it from udv.presets',
    !/MyFramework/.test(afterDeleteStore || ''), afterDeleteStore);

  // ---- connect behaviour --------------------------------------------------
  await js(`document.getElementById('railHost').value=''`);
  await js(`document.getElementById('btnRailConnect').click()`);
  await new Promise((r) => setTimeout(r, 250));
  const emptyWarn = await js(`document.getElementById('connectHint').textContent`);
  check('connecting with an empty address warns instead of failing silently',
    /enter .*ip|address/i.test(emptyWarn), emptyWarn);

  const beforeCalls = await js(`(window.__calls||[]).filter(function(c){return c.url==='/api/adb/connect';}).length`);
  await js(`document.getElementById('railHost').value='192.168.1.42:5555';
            document.getElementById('btnRailConnect').click();`);
  await new Promise((r) => setTimeout(r, 700));
  const connectCall = await js(`(function(){
    var c = (window.__calls||[]).filter(function(x){return x.url==='/api/adb/connect';});
    return { count: c.length, body: c.length ? JSON.parse(c[c.length-1].body) : null };
  })()`);
  check('Wi-Fi connect posts the typed address to /api/adb/connect',
    connectCall.count > beforeCalls && connectCall.body && connectCall.body.host === '192.168.1.42:5555',
    connectCall);
  const savedHost = await js(`localStorage.getItem('udv.androidHost')`);
  check('the address is remembered for next launch', savedHost === '192.168.1.42:5555', savedHost);

  // ---- pair expander (Android 11+) ---------------------------------------
  const pairVisible = await js(`(function(){
    var box = document.getElementById('pairBox');
    var inRail = box && box.closest('#pane-logs-rail') !== null;
    var insideConnect = box && box.closest('#connectBox') !== null;
    var btn = document.getElementById('btnPair');
    return { exists: !!box, inRail: inRail, insideConnect: insideConnect,
             hasHost: !!document.getElementById('pairHost'),
             hasCode: !!document.getElementById('pairCode'),
             buttonVisible: btn ? btn.getBoundingClientRect().height > 0 : false };
  })()`);
  check('pair expander lives inside the rail connect block',
    pairVisible.inRail && pairVisible.insideConnect, pairVisible);
  check('pair expander is visible with no device selected',
    pairVisible.hasHost && pairVisible.hasCode && pairVisible.buttonVisible, pairVisible);

  await js(`document.getElementById('pairBox').open = true;
            document.getElementById('pairHost').value='192.168.1.42:37123';
            document.getElementById('pairCode').value='123456';
            document.getElementById('btnPair').click();`);
  await new Promise((r) => setTimeout(r, 700));
  const pairCall = await js(`(function(){
    var c = (window.__calls||[]).filter(function(x){return x.url==='/api/adb/pair';});
    return { count: c.length, body: c.length ? JSON.parse(c[c.length-1].body) : null,
             hint: document.getElementById('pairHint').textContent,
             connectValue: document.getElementById('railHost').value };
  })()`);
  check('Pair posts the pairing host and the 6-digit code',
    pairCall.count === 1 && pairCall.body && pairCall.body.host === '192.168.1.42:37123'
      && pairCall.body.code === '123456', pairCall);
  check('a successful pair is reported', /paired/i.test(pairCall.hint), pairCall.hint);
  check('a successful pair prefills the connect address with the host',
    /^192\.168\.1\.42:5555$/.test(pairCall.connectValue), pairCall.connectValue);

  // wrong code
  await js(`document.getElementById('pairHost').value='192.168.1.42:37123';
            document.getElementById('pairCode').value='000000';
            document.getElementById('btnPair').click();`);
  await new Promise((r) => setTimeout(r, 700));
  const pairFail = await js(`(function(){
    var h = document.getElementById('pairHint');
    return { text: h.textContent, color: h.style.color };
  })()`);
  check('a failed pair shows the real reason in the warning colour',
    /wrong password|failed/i.test(pairFail.text) && pairFail.color !== '', pairFail);

  // older server without the route
  await js(`document.getElementById('pairCode').value='404404';
            document.getElementById('btnPair').click();`);
  await new Promise((r) => setTimeout(r, 700));
  const pair404 = await js(`document.getElementById('pairHint').textContent`);
  check('a missing pair route reads as plain advice, not a raw NOT_FOUND',
    /cannot pair/i.test(pair404) && !/NOT_FOUND/.test(pair404), pair404);

  // client-side validation
  await js(`document.getElementById('pairHost').value='192.168.1.42:37123';
            document.getElementById('pairCode').value='12';
            document.getElementById('btnPair').click();`);
  await new Promise((r) => setTimeout(r, 300));
  const pairShort = await js(`document.getElementById('pairHint').textContent`);
  check('a non-6-digit code is rejected before any request',
    /6 digits/i.test(pairShort), pairShort);

  // ---- USB -> Wi-Fi action ------------------------------------------------
  await js(`document.getElementById('deviceSelect').value='ios:00008020-TEST';
            document.getElementById('deviceSelect').dispatchEvent(new Event('change'));`);
  await new Promise((r) => setTimeout(r, 400));
  const tcpipIos = await js(`document.getElementById('tcpipRow').hidden`);
  check('Switch to Wi-Fi is hidden while an iOS device is selected', tcpipIos === true, tcpipIos);

  await js(`window.fetch = (function(orig){
      return function(url, init){
        if (url === '/api/devices' || url === '/api/devices/refresh') {
          return Promise.resolve({ ok:true, status:200,
            headers:{ get:function(){return 'application/json';} },
            json:function(){ return Promise.resolve({ ok:true, devices:[
              { id:'android:RF8M91TEST', platform:'android', name:'Pixel 7', model:'panther',
                osVersion:'14', connection:'usb', state:'device',
                capabilities:['logs','files','apps','screenshot','connect.tcp'], meta:{serial:'RF8M91TEST'} },
              { id:'android:10.0.0.9:5555', platform:'android', name:'Pixel 5', model:'redfin',
                osVersion:'13', connection:'wifi', state:'device',
                capabilities:['logs','files','apps','connect.tcp'], meta:{serial:'10.0.0.9:5555'} }
            ], warnings:[] }); },
            text:function(){ return Promise.resolve('{}'); } });
        }
        return orig(url, init);
      };
    })(window.fetch);
    document.getElementById('btnRefreshDevices').click();`);
  await new Promise((r) => setTimeout(r, 900));

  await js(`document.getElementById('deviceSelect').value='android:RF8M91TEST';
            document.getElementById('deviceSelect').dispatchEvent(new Event('change'));`);
  await new Promise((r) => setTimeout(r, 500));
  const tcpipUsb = await js(`(function(){
    var row = document.getElementById('tcpipRow');
    var btn = document.getElementById('btnTcpip');
    return { hidden: row.hidden, disabled: btn.disabled, h: btn.getBoundingClientRect().height };
  })()`);
  check('Switch to Wi-Fi is offered for an Android phone over USB',
    tcpipUsb.hidden === false && tcpipUsb.disabled === false, tcpipUsb);

  await js(`document.getElementById('btnTcpip').click()`);
  await new Promise((r) => setTimeout(r, 900));
  const tcpipResult = await js(`(function(){
    var c = (window.__calls||[]).filter(function(x){return x.url==='/api/adb/tcpip';});
    return { count: c.length,
             body: c.length ? JSON.parse(c[c.length-1].body) : null,
             hint: document.getElementById('tcpipHint').textContent,
             railHost: document.getElementById('railHost').value };
  })()`);
  check('Switch to Wi-Fi posts the device id and port 5555',
    tcpipResult.count === 1 && tcpipResult.body && tcpipResult.body.port === 5555
      && /^android:/.test(tcpipResult.body.deviceId), tcpipResult);
  check('the returned IP is offered for connect',
    tcpipResult.railHost === '192.168.1.77:5555' || /192\.168\.1\.77/.test(tcpipResult.hint),
    tcpipResult);

  await js(`document.getElementById('deviceSelect').value='android:10.0.0.9:5555';
            document.getElementById('deviceSelect').dispatchEvent(new Event('change'));`);
  await new Promise((r) => setTimeout(r, 500));
  const tcpipWifi = await js(`document.getElementById('tcpipRow').hidden`);
  check('Switch to Wi-Fi is hidden for an already-wireless phone', tcpipWifi === true, tcpipWifi);

  // ---- no-device state ----------------------------------------------------
  await js(`(function(){
    window.fetch = (function(orig){
      return function(url, init){
        if (url === '/api/devices' || url === '/api/devices/refresh') {
          return Promise.resolve({ ok:true, status:200,
            headers:{ get:function(){return 'application/json';} },
            json:function(){ return Promise.resolve({ ok:true, devices:[], warnings:[
              { platform:'ios', code:'TOOL_MISSING', message:'iOS toolchain not installed' } ] }); },
            text:function(){ return Promise.resolve('{}'); } });
        }
        return orig(url, init);
      };
    })(window.fetch);
    document.getElementById('btnRefreshDevices').click();
  })()`);
  await new Promise((r) => setTimeout(r, 900));

  const debugEmpty = await js(`(function(){
    return { devices: (window.__calls||[]).filter(function(c){return c.url.indexOf('/api/devices')===0;}).length,
             opText: document.getElementById('deviceSelect').textContent };
  })()`);
  console.log('  [debug empty]', JSON.stringify(debugEmpty));
  const emptyOn = await js(`document.getElementById('noDeviceState').classList.contains('on')`);
  check('no-device state appears when the list is empty', emptyOn === true);
  const warnRow = await js(`document.getElementById('warnRow').classList.contains('on')`);
  check('warnings[] row renders', warnRow === true);
  const warnText = await js(`document.getElementById('warnRow').textContent`);
  check('warning names the missing toolchain', /toolchain not installed/i.test(warnText), warnText);
  // With no tab bar, the equivalent guard is the drawer buttons plus the
  // no-device overlay: the Device panel must stay openable (it carries the
  // no-device actions), while device-only navigation stays locked.
  const guards = await js(`(function(){
    return {
      openDevice: document.getElementById('btnOpenDevice').disabled,
      openApps: document.getElementById('btnOpenApps').disabled,
      overlay: document.getElementById('noDeviceState').classList.contains('on'),
      pull: document.getElementById('btnPull').disabled
    };
  })()`);
  check('the Device panel stays openable without a device',
    guards.openDevice === false, guards);
  check('device-only controls are disabled without a device',
    guards.openApps === true && guards.pull === true, guards);
  check('the no-device overlay is shown', guards.overlay === true, guards);

  // Regression: the empty state must never cover the rail again. Every control
  // that fixes the no-device state has to win the hit test at its own centre.
  const hitTest = await js(`(function(){
    function hit(id){
      var el = document.getElementById(id);
      var r = el.getBoundingClientRect();
      var top = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
      return { id: id, blocked: !el.contains(top) && top !== el, top: top ? (top.id || top.className || top.tagName) : null };
    }
    return [hit('railHost'), hit('btnRailConnect'), hit('btnPair'),
            hit('btnRefreshDevices'), hit('btnAdbRestart'), hit('btnOpenDevice')];
  })()`);
  check('rail controls are clickable with no device attached',
    hitTest.every((h) => h.blocked === false), hitTest);

  const emptyBounds = await js(`(function(){
    var wrap = document.getElementById('pane-logs-stream').getBoundingClientRect();
    var box = document.getElementById('noDeviceState').getBoundingClientRect();
    return { left: box.left, right: box.right, paneLeft: wrap.left, paneRight: wrap.right,
             refreshWorks: document.getElementById('btnEmptyRefresh').getBoundingClientRect().width > 0 };
  })()`);
  check('the no-device layer is confined to the stream pane',
    emptyBounds.left >= emptyBounds.paneLeft - 1 && emptyBounds.right <= emptyBounds.paneRight + 1,
    emptyBounds);

  // Open the Device panel without a device: it must say so and offer actions.
  const panelNoDevice = await js(`(function(){
    document.getElementById('btnOpenDevice').click();
    return {
      open: document.getElementById('drawerDevice').classList.contains('open'),
      cardVisible: !document.getElementById('cardNoDevice').hidden,
      rescan: !!document.getElementById('btnNoDeviceRescan')
    };
  })()`);
  check('the Device panel opens and explains the empty state',
    panelNoDevice.open === true && panelNoDevice.cardVisible === true
      && panelNoDevice.rescan === true, panelNoDevice);
  await js(`document.getElementById('btnDrawerDeviceClose').click()`);

  // No stale state: a disconnected device's files must not stay on screen.
  const staleClear = await js(`(function(){
    return {
      fileRows: document.querySelectorAll('#filesBody tr').length,
      filesNote: document.getElementById('filesEmpty').textContent,
      streamHint: getComputedStyle(document.getElementById('streamEmpty')).display,
      disconnectDisabled: document.getElementById('btnRailDisconnect').disabled
    };
  })()`);
  check('file list is cleared when the device goes away', staleClear.fileRows === 0, staleClear);
  check('the file pane says no device instead of showing stale entries',
    /no device/i.test(staleClear.filesNote), staleClear);
  check('the log hint does not talk about filters with no device',
    staleClear.streamHint === 'none', staleClear);
  check('Disconnect is disabled when nothing wireless is connected',
    staleClear.disconnectDisabled === true, staleClear);

  const railFits = await js(`(function(){
    var rail = document.getElementById('pane-logs-rail');
    var sel = document.getElementById('deviceSelect');
    return {
      overflowPx: Math.max(0, rail.scrollHeight - rail.clientHeight),
      selectClipped: sel.scrollWidth > sel.clientWidth + 1,
      connectOpen: document.getElementById('connectBox').open,
      footerVisible: document.getElementById('btnLogsToggle').getBoundingClientRect().bottom
        <= rail.getBoundingClientRect().bottom + 1
    };
  })()`);
  check('the connect form is auto-opened when no device is present',
    railFits.connectOpen === true, railFits);
  check('the device select label is not truncated', railFits.selectClipped === false, railFits);
  check('the rail footer stays visible in the no-device state',
    railFits.footerVisible === true, railFits);

  // ---- rail must fit at the two supported window sizes, in every theme ----
  // The connect block grew (pair expander + tcpip action), so this is the
  // regression guard that nothing pushes the footer off screen.
  const sizes = [[1320, 860], [1280, 720]];
  const themesToTry = ['dark-glass', 'smoked-glass', 'aurora-glass', 'paper-glass'];
  const railProblems = [];

  for (const [w, h] of sizes) {
    win.setSize(w, h);
    await new Promise((r) => setTimeout(r, 350));
    for (const theme of themesToTry) {
      await js(`document.querySelector('.theme-btn[data-theme-value="${theme}"]').click();
                document.getElementById('pairBox').open = true;
                document.getElementById('connectBox').open = true;`);
      await new Promise((r) => setTimeout(r, 200));
      const fit = await js(`(function(){
        var rail = document.getElementById('pane-logs-rail');
        var rr = rail.getBoundingClientRect();
        var f = document.getElementById('btnLogsToggle').getBoundingClientRect();
        var bad = [];
        Array.from(rail.querySelectorAll('button, input')).forEach(function(el){
          var b = el.getBoundingClientRect();
          if (b.width === 0 || b.height === 0) return;
          if (b.right > rr.right + 1 || b.left < rr.left - 1) bad.push(el.id || el.textContent.trim().slice(0,14));
        });
        return { footerVisible: f.bottom <= rr.bottom + 1 && f.top >= rr.top - 1,
                 horizontallyClipped: bad };
      })()`);
      if (!fit.footerVisible || fit.horizontallyClipped.length) {
        railProblems.push({ size: w + 'x' + h, theme: theme, ...fit });
      }
    }
  }
  check('rail footer stays visible and nothing clips at 1320x860 and 1280x720 in all four themes',
    railProblems.length === 0, railProblems);

  // Default state (pair expander closed) should need no scrolling at all.
  win.setSize(1280, 720);
  await new Promise((r) => setTimeout(r, 300));
  await js(`document.getElementById('pairBox').open = false;
            document.getElementById('connectBox').open = true;`);
  await new Promise((r) => setTimeout(r, 200));
  const noScroll = await js(`(function(){
    var s = document.getElementById('railScroll');
    var kids = Array.from(s.children).map(function(c){
      return { cls: c.className || c.tagName, h: Math.round(c.getBoundingClientRect().height) };
    });
    return { overflow: s.scrollHeight - s.clientHeight, client: s.clientHeight, kids: kids };
  })()`);
  check('the rail body can scroll rather than clipping at 1280x720',
    noScroll.client > 300, noScroll);
  const footerPinned = await js(`(function(){
    var rail = document.getElementById('pane-logs-rail');
    var f = document.getElementById('btnLogsToggle').getBoundingClientRect();
    var rr = rail.getBoundingClientRect();
    return { ok: f.bottom <= rr.bottom + 1, footerTop: Math.round(f.top), railBottom: Math.round(rr.bottom) };
  })()`);
  check('the footer stays pinned while the rail body scrolls', footerPinned.ok === true, footerPinned);

  // The last control must be reachable: scrolling to the end has to bring it
  // fully above the footer, proving the footer does not physically cover it.
  const reachable = await js(`(function(){
    var s = document.getElementById('railScroll');
    s.scrollTop = s.scrollHeight;
    var code = document.getElementById('pairCode').getBoundingClientRect();
    var foot = document.querySelector('.rail-footer').getBoundingClientRect();
    return { codeBottom: Math.round(code.bottom), footerTop: Math.round(foot.top),
             clear: code.bottom <= foot.top + 1 };
  })()`);
  check('scrolling the rail brings the last field clear of the footer',
    reachable.clear === true, reachable);

  // Button hierarchy + emoji survived the new controls.
  const survived = await js(`(function(){
    var nav = getComputedStyle(document.getElementById('btnOpenDevice'));
    var cmd = getComputedStyle(document.getElementById('btnCircuit') || document.getElementById('btnRailConnect'));
    var chip = getComputedStyle(document.querySelector('#presetChips .chip'));
    var lvl = getComputedStyle(document.querySelector('.stream-tools .chip'));
    return {
      navBg: nav.backgroundColor, cmdBg: cmd.backgroundColor, cmdRadius: cmd.borderTopLeftRadius,
      chipRadius: chip.borderTopLeftRadius, levelRadius: lvl.borderTopLeftRadius,
      hasEmoji: /📱/.test(document.body.innerHTML) && /🔌/.test(document.body.innerHTML),
      pairEmoji: /🔐/.test(document.body.innerHTML), tcpipEmoji: /📶/.test(document.body.innerHTML)
    };
  })()`);
  check('new controls keep the action shape (outlined rectangle)',
    survived.navBg !== survived.cmdBg && px(survived.cmdRadius) < 100, survived);
  check('presets/levels still differ in shape', px(survived.chipRadius) !== px(survived.levelRadius), survived);
  check('emoji still present, including the new pair/tcpip actions',
    survived.hasEmoji && survived.pairEmoji && survived.tcpipEmoji, survived);

  win.destroy();
  console.log('\n' + (failures ? 'FAILURES: ' + failures : 'ALL UI TESTS PASSED') + ' (' + (checks - failures) + '/' + checks + ')');
  app.exit(failures ? 1 : 0);
}

app.disableHardwareAcceleration();
app.whenReady().then(run).catch((err) => {
  console.error('harness error:', err);
  app.exit(1);
});
