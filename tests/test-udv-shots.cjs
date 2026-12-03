// Renders unity-device-viewer across tabs and themes to .screenshots/*.png so the
// layout can be reviewed as pixels, not assumptions.
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const OUT = path.join(__dirname, '.screenshots');

async function shot(win, name) {
  await new Promise((r) => setTimeout(r, 700));
  const img = await win.capturePage();
  fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG());
  console.log('  wrote ' + name + '.png');
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });

  const win = new BrowserWindow({
    width: 1320, height: 860, show: false,
    webPreferences: {
      contextIsolation: false, nodeIntegration: false, sandbox: false,
      preload: path.join(__dirname, 'test-udv-preload.cjs')
    }
  });

  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(__dirname, '..', 'index.html'));
  await new Promise((r) => setTimeout(r, 1200));

  const js = (code) => win.webContents.executeJavaScript(code);

  await js(`window.__emit('line', { t: 'NullReferenceException: Object reference not set to an instance of an object', process: 'Unity', level: 'error', ts: '12:04:11.882' })`);
  await js(`window.__emit('line', { t: 'Initialize engine version: 2022.3.62f1', process: 'Unity', level: 'info', ts: '12:04:12.001' })`);
  await js(`window.__emit('line', { t: 'Renderer: Apple M1 Pro', process: 'Unity', level: 'info', ts: '12:04:12.014' })`);
  await js(`window.__emit('status', { state: 'started' })`);
  await shot(win, '01-logs-dark');

  await shot(win, '02-files-dark');

  await js(`(function(){
    var rows = Array.from(document.querySelectorAll('#filesBody tr'));
    var row = rows.filter(function(r){return /screenshot\\.png/.test(r.textContent);})[0];
    if (row) row.click();
  })()`);
  await shot(win, '03-preview-image-dark');

  await js(`document.getElementById('btnOpenDevice').click()`);
  await shot(win, '04-device-android');

  await js(`document.getElementById('deviceSelect').value='ios:00008020-TEST';document.getElementById('deviceSelect').dispatchEvent(new Event('change'));`);
  await new Promise((r) => setTimeout(r, 1400));
  await shot(win, '05-device-ios');

  await js(`document.getElementById('btnOpenApps').click()`);
  await shot(win, '06-apps-ios');

  // themes
  for (const theme of ['smoked-glass', 'aurora-glass', 'paper-glass']) {
    await js(`document.querySelector('.theme-btn[data-theme-value="${theme}"]').click()`);
    await js(`document.getElementById('btnDrawerAppsClose').click()`);
    await js(`document.getElementById('btnDrawerDeviceClose').click()`);
    await shot(win, '07-logs-' + theme.replace('-glass', ''));
  }

  // No-device state: the exact screen the user was stuck on.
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
  await shot(win, '08-no-device-dark');

  // Pair expander + tcpip row, and a short 1280x720 window.
  // No-device state with every expander COLLAPSED: ADB recovery must still show.
  await js(`document.getElementById('connectBox').open = false;
            document.getElementById('pairBox').open = false;`);
  await shot(win, '11-adb-recovery-collapsed');
  await js(`document.getElementById('connectBox').open = true;
            document.getElementById('pairBox').open = true;
            document.getElementById('pairHost').value='192.168.1.42:37123';
            document.getElementById('pairCode').value='123456';`);
  await shot(win, '09-pair-dark');
  const hasAdbBtns = await js(`(function(){
    var r = document.getElementById('btnAdbRestart');
    var k = document.getElementById('btnAdbKill');
    return { restart: !!r, kill: !!k,
             restartH: r ? Math.round(r.getBoundingClientRect().height) : 0,
             connectOpen: document.getElementById('connectBox').open,
             sameRow: !!document.getElementById('adbRecoveryRow') };
  })()`);
  console.log('  [adb buttons]', JSON.stringify(hasAdbBtns));

  win.setSize(1280, 720);
  await new Promise((r) => setTimeout(r, 500));
  await shot(win, '10-small-720');

  win.destroy();
  app.exit(0);
}).catch((err) => { console.error(err); app.exit(1); });
