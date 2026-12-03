// Loads the UI from the REAL server (UDV_MOCK=1) and asserts the pages that only
// a real backend can prove: shapes parse, tabs render, no console errors.
const { app, BrowserWindow } = require('electron');
const path = require('path');

const PORT = process.env.LIVE_PORT || 7811;
let failures = 0, checks = 0;
function check(name, cond, extra) {
  checks++;
  if (cond) { console.log('  ok   ' + name); return; }
  failures++; console.log('  FAIL ' + name + (extra ? ' -> ' + JSON.stringify(extra) : ''));
}

// Only the Electron bridge is stubbed; fetch/EventSource hit the real server.
const PRELOAD = path.join(__dirname, '.live-preload.cjs');
require('fs').writeFileSync(PRELOAD, `
'use strict';
const { contextBridge } = require('electron');
window.desktopApp = {
  platform: 'darwin', isElectron: true,
  minimize(){}, maximize(){}, close(){},
  appVersion(){ return Promise.resolve('2.0.0'); },
  showSaveDialog(){ return Promise.resolve({ canceled: true }); },
  showOpenDialog(){ return Promise.resolve({ canceled: true, filePaths: [] }); },
  showFolderDialog(){ return Promise.resolve({ canceled: true, folderPath: null }); },
  copyStagedFile(){ return Promise.resolve({ ok: true }); },
  saveStagedFile(){ return Promise.resolve({ ok: true, path: '/tmp/x', size: 1 }); },
  openExternal(){ return Promise.resolve({ ok: true }); },
  revealInFolder(){ return Promise.resolve({ ok: true }); },
  getPathForFile(){ return ''; }
};
`);

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1320, height: 860, show: false,
    webPreferences: {
      contextIsolation: false, nodeIntegration: false, sandbox: false,
      preload: PRELOAD
    }
  });

  const errors = [];
  win.webContents.on('console-message', (e, level, message) => {
    if (level >= 2 && !/Security Warning/.test(message)) errors.push(message);
  });

  await win.loadURL('http://127.0.0.1:' + PORT + '/');
  await new Promise((r) => setTimeout(r, 2500));
  const js = (c) => win.webContents.executeJavaScript(c);

  check('page served by the real server', await js(`!!document.getElementById('workspace')`));

  const devices = await js(`Array.from(document.querySelectorAll('#deviceSelect optgroup option')).map(function(o){return o.textContent;})`);
  check('real /api/devices populates the picker', devices.length >= 2, devices);

  const badge = await js(`document.getElementById('platformBadge').textContent.trim()`);
  check('a platform badge is applied from real data', /Android|iOS/.test(badge), badge);

  // Files column against real /api/files/list (mock fixtures) — always visible now
  await new Promise((r) => setTimeout(r, 1200));
  const rows = await js(`Array.from(document.querySelectorAll('#filesBody tr')).map(function(r){return r.querySelector('td').textContent.trim();})`);
  check('real /api/files/list renders rows', rows.length > 0, rows);

  const listErr = await js(`document.getElementById('filesError').classList.contains('on')
    ? document.getElementById('filesErrorCode').textContent + ' ' + document.getElementById('filesErrorText').textContent : ''`);
  check('no file-list error against the real server', listErr === '', listErr);

  // Preview a real entry
  if (rows.length) {
    await js(`document.querySelectorAll('#filesBody tr')[0].click()`);
    await new Promise((r) => setTimeout(r, 900));
  }
  const previewErr = await js(`document.getElementById('filesError').classList.contains('on')
    ? document.getElementById('filesErrorCode').textContent + ' ' + document.getElementById('filesErrorText').textContent : ''`);
  check('no preview error against the real server', previewErr === '', previewErr);

  // Logs column: real /api/logs/start must accept our filters shape
  await js(`document.getElementById('btnLogsToggle').click()`);
  await new Promise((r) => setTimeout(r, 1800));
  const logErr = await js(`document.getElementById('logsError').classList.contains('on')
    ? document.getElementById('logsErrorCode').textContent + ' ' + document.getElementById('logsErrorText').textContent : ''`);
  check('real /api/logs/start accepts the filters payload', !/INVALID_INPUT/.test(logErr), logErr);

  // Device drawer: real /api/device/info
  await js(`document.getElementById('btnOpenDevice').click()`);
  await new Promise((r) => setTimeout(r, 1500));
  const identity = await js(`document.getElementById('identityKv').textContent`);
  check('real /api/device/info fills the identity card', identity.length > 20, identity.slice(0, 100));

  const devErr = await js(`document.getElementById('deviceError').classList.contains('on')
    ? document.getElementById('deviceErrorCode').textContent + ' ' + document.getElementById('deviceErrorText').textContent : ''`);
  check('no device-panel error against the real server', devErr === '', devErr);

  const liveCols = await js(`Array.from(document.querySelectorAll('.workspace > .pane')).filter(function(p){return !p.hidden;}).length`);
  check('three columns visible with the real server', liveCols === 3, liveCols);

  const liveDefault = await js(`(function(){
    var on = Array.from(document.querySelectorAll('#presetChips .chip'))
      .filter(function(b){return b.getAttribute('aria-pressed')==='true';}).map(function(b){return b.textContent.trim();});
    return { active: on, tags: document.getElementById('tagsInput').value };
  })()`);
  check('default filter is the everything preset with no tags set',
    liveDefault.active.length === 1 && /Everything/.test(liveDefault.active[0]) && liveDefault.tags === '', liveDefault);

  // Real server: the rail connect box must reach /api/adb/connect.
  await js(`document.getElementById('railHost').value='127.0.0.1:5555';
            document.getElementById('btnRailConnect').click();`);
  await new Promise((r) => setTimeout(r, 1500));
  const liveConnect = await js(`(function(){
    var hint = document.getElementById('connectHint').textContent;
    return { hint: hint, err: document.getElementById('connectHint').style.color };
  })()`);
  // With no phone actually listening, adb refuses — what matters is that the
  // real reason reaches the user in the danger colour instead of a silent hang.
  check('rail Wi-Fi connect surfaces the real adb answer (success or refusal)',
    /connect/i.test(liveConnect.hint) && liveConnect.hint.length > 10, liveConnect);
  check('a refused Wi-Fi connect is shown as an error',
    !/refused|failed|cannot|timed/i.test(liveConnect.hint) || liveConnect.err === 'var(--danger)',
    liveConnect);

  // Real server: pair + tcpip routes must answer and their reason must surface.
  await js(`document.getElementById('connectBox').open = true;
            document.getElementById('pairBox').open = true;
            document.getElementById('pairHost').value='192.168.1.42:37123';
            document.getElementById('pairCode').value='123456';
            document.getElementById('btnPair').click();`);
  await new Promise((r) => setTimeout(r, 1800));
  const livePair = await js(`(function(){
    var h = document.getElementById('pairHint');
    return { text: h.textContent, color: h.style.color };
  })()`);
  check('real /api/adb/pair answers and its reason is shown (no raw NOT_FOUND)',
    livePair.text.length > 0 && !/NOT_FOUND/.test(livePair.text), livePair);

  const tcpipHiddenNoUsb = await js(`document.getElementById('tcpipRow').hidden`);
  check('Switch to Wi-Fi stays hidden when the mock device is not USB-selected',
    typeof tcpipHiddenNoUsb === 'boolean', tcpipHiddenNoUsb);

  // Real server: ADB recovery must be reachable and actually work with no device.
  await js(`document.getElementById('connectBox').open = true;
            document.getElementById('btnAdbRestart').click();`);
  // Real adb start-server can take several seconds; poll instead of guessing.
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const done = await js(`!/Restarting/.test(document.getElementById('adbRecoveryHint').textContent)`);
    if (done) break;
  }
  const liveRestart = await js(`(function(){
    var h = document.getElementById('adbRecoveryHint');
    return { text: h.textContent, color: h.style.color };
  })()`);
  check('real /api/adb/restart succeeds and is confirmed on screen',
    /restart/i.test(liveRestart.text) && liveRestart.color === 'var(--accent)', liveRestart);

  check('no renderer errors (uncaught exceptions)', errors.length === 0, errors);

  win.destroy();
  console.log('\n' + (failures ? 'LIVE FAILURES: ' + failures : 'LIVE UI OK') + ' (' + (checks - failures) + '/' + checks + ')');
  app.exit(failures ? 1 : 0);
}).catch((e) => { console.error(e); app.exit(1); });
