// Proves the Electron shell evicts a stale server on port 7800 instead of
// reusing it. Starts a fake "old version" holder, launches the real app, and
// waits for /api/health to report this build.
const { spawn, execSync } = require('child_process');
const http = require('http');
const path = require('path');

const PORT = 7800;
const APP = path.join(__dirname, '..'); // app dir, so Electron reads package.json for getVersion()
const ELECTRON = process.argv[2];

function health() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/api/health`, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(900, () => { req.destroy(); resolve(null); });
  });
}

function freePort() {
  try {
    const pids = execSync(`lsof -ti tcp:${PORT}`, { encoding: 'utf8' })
      .split('\n').map((s) => parseInt(s, 10)).filter(Boolean);
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch (e) {} }
  } catch (e) { /* nothing listening */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let failures = 0;
  const check = (name, cond, extra) => {
    if (cond) { console.log('  ok   ' + name); return; }
    failures++; console.log('  FAIL ' + name + (extra ? ' -> ' + JSON.stringify(extra) : ''));
  };

  freePort();
  await sleep(400);

  // A stale holder in its OWN process: the shell evicts it by PID, so hosting it
  // in this process would kill the test runner along with it.
  const staleProc = spawn(process.execPath, [path.join(__dirname, 'test-udv-stale.cjs')], {
    stdio: 'ignore', detached: true, env: Object.assign({}, process.env, { PORT: String(PORT) })
  });
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    if (await health()) break;
  }
  check('a stale 1.0.0 server holds port 7800', (await health() || {}).version === '1.0.0');

  const logFd = require('fs').openSync('/tmp/udv-child.log', 'w');
  // Run the launcher through node explicitly: the CLI script is not guaranteed
  // to be executable when spawned directly.
  const child = spawn(process.execPath, [ELECTRON, APP], { stdio: ['ignore', logFd, logFd], detached: true });
  child.on('error', (e) => console.log('  [spawn error]', e.message));
  child.on('exit', (code, sig) => console.log('  [child exited]', code, sig));

  let current = null;
  for (let i = 0; i < 40; i++) {
    await sleep(400);
    current = await health();
    console.log('  [poll ' + i + '] ' + JSON.stringify(current));
    if (current && current.version === require('../package.json').version) break;
  }

  check('the shell replaced the stale holder with this build',
    !!current && current.version === require('../package.json').version, current);
  check('the health payload names this app',
    !!current && current.app === 'mobile-device-bridge', current);

  try { process.kill(-child.pid, 'SIGTERM'); } catch (e) { try { child.kill(); } catch (e2) {} }
  await sleep(1500);
  freePort();
  try { process.kill(-staleProc.pid, 'SIGKILL'); } catch (e) { try { staleProc.kill('SIGKILL'); } catch (e2) {} }
  await sleep(300);

  const after = await health();
  check('port 7800 is free after the app quits', after === null, after);

  console.log('\n' + (failures ? 'LIFECYCLE FAILURES: ' + failures : 'LIFECYCLE OK'));
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
