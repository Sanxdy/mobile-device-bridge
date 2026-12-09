#!/usr/bin/env node
'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const rawArgs = process.argv.slice(2);
const scenario = process.env.ADB_SCENARIO || 'happy';

function fail(msg, code = 1) {
  process.stderr.write(msg + '\n');
  process.exit(code);
}

if (scenario === 'missing') {
  fail('adb: command not found', 127);
}

// Parse -s <serial>
let serial = null;
const args = [];
for (let i = 0; i < rawArgs.length; i++) {
  if (rawArgs[i] === '-s' && i + 1 < rawArgs.length && args.length === 0) {
    serial = rawArgs[i + 1];
    i++;
    continue;
  }
  args.push(rawArgs[i]);
}

const cmd = args[0] || '';

if (cmd === 'version') {
  process.stdout.write('Android Debug Bridge version 1.0.41\nVersion 35.0.2-12147458\n');
  process.exit(0);
}

if (cmd === 'devices') {
  process.stdout.write('List of devices attached\n');
  if (scenario === 'empty') {
    process.exit(0);
  }
  if (scenario === 'unauthorized') {
    process.stdout.write('RF8M91XXXXX            unauthorized usb:1-1 transport_id:1\n');
    process.exit(0);
  }
  if (scenario === 'offline') {
    process.stdout.write('RF8M91XXXXX            offline usb:1-1 transport_id:1\n');
    process.exit(0);
  }
  process.stdout.write('RF8M91XXXXX            device usb:1-1 product:panther model:Pixel_7 device:panther transport_id:1\n');
  process.stdout.write('192.168.1.50:5555      device product:cheetah model:Pixel_7_Pro device:cheetah transport_id:2\n');
  process.exit(0);
}

if (cmd === 'kill-server') {
  if (scenario === 'restart_fail') fail('cannot connect to daemon', 1);
  process.exit(0);
}

if (cmd === 'start-server') {
  if (scenario === 'restart_fail') fail('daemon not running; starting now at tcp:5037\nADB server didn\'t ACK', 1);
  process.stdout.write('* daemon started successfully\n');
  process.exit(0);
}

if (cmd === 'connect') {
  const host = args[1] || '127.0.0.1:5555';
  if (scenario === 'connect_fail') {
    process.stderr.write(`failed to connect to ${host}\n`);
    process.exit(1);
  }
  process.stdout.write(`connected to ${host}\n`);
  process.exit(0);
}

if (cmd === 'pair') {
  const host = args[1] || '';
  const code = args[2] || '';
  if (scenario === 'pair_bad_code' || code === '000000') {
    process.stderr.write(`Failed: Wrong password or connection was dropped.\n`);
    process.exit(1);
  }
  if (scenario === 'pair_unreachable') {
    process.stderr.write(`Failed: cannot connect to ${host}: Connection refused\n`);
    process.exit(1);
  }
  process.stdout.write(`Successfully paired to ${host} [guid=adb-RF8M91XXXXX-abc123]\n`);
  process.exit(0);
}

if (cmd === 'tcpip') {
  const port = args[1] || '5555';
  if (scenario === 'tcpip_fail') {
    process.stderr.write('error: no devices/emulators found\n');
    process.exit(1);
  }
  process.stdout.write(`restarting in TCP mode port: ${port}\n`);
  process.exit(0);
}

if (cmd === 'disconnect') {
  process.stdout.write('disconnected everything\n');
  process.exit(0);
}

if (cmd === 'get-state') {
  if (scenario === 'unauthorized') fail('error: device unauthorized.', 1);
  if (scenario === 'offline') fail('error: device offline', 1);
  if (scenario === 'empty') fail('error: no devices/emulators found', 1);
  process.stdout.write('device\n');
  process.exit(0);
}

if (cmd === 'forward') {
  const fwdDir = process.env.FAKE_SCRCPY_STATE_DIR || os.tmpdir();
  if (args[1] === '--remove') {
    process.exit(0);
  }
  const localSpec = args[1] || '';
  const remoteSpec = args[2] || '';
  const portM = /^tcp:(\d+)$/.exec(localSpec);
  const scidM = /scrcpy_([0-9a-fA-F]+)/.exec(remoteSpec);
  if (portM && scidM) {
    fs.writeFileSync(path.join(fwdDir, `fake-scrcpy-${scidM[1]}.port`), portM[1]);
    process.stdout.write(`${portM[1]}\n`);
  }
  process.exit(0);
}

if (cmd === 'logcat') {
  if (scenario === 'logcat_exit') {
    fail('logcat: device offline', 1);
  }
  const sIdx = args.indexOf('-s');
  const tagFilter = sIdx !== -1 ? (args[sIdx + 1] || '') : '';
  const tags = tagFilter ? tagFilter.split(',') : [];
  const sample = [
    { tag: 'Unity', line: '12-02 16:30:00.100  1234  1234 I Unity   : UnityPlayer initialized' },
    { tag: 'ActivityManager', line: '12-02 16:30:00.200   500   500 I ActivityManager: Displayed com.DefaultCompany.Game' },
    { tag: 'Unity', line: '12-02 16:30:00.300  1234  1234 E Unity   : NullReferenceException: Object reference not set' },
  ];
  let idx = 0;
  const emit = () => {
    const item = sample[idx % sample.length];
    idx++;
    if (tags.length && !tags.includes(item.tag)) return;
    process.stdout.write(item.line + '\n');
  };
  emit();
  const timer = setInterval(emit, 20);
  process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
  process.on('SIGINT', () => { clearInterval(timer); process.exit(0); });
  return;
}

if (cmd === 'exec-out' && args[1] === 'screencap' && args[2] === '-p') {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  process.stdout.write(png);
  process.exit(0);
}

if (cmd === 'pull') {
  const remotePath = args[1] || '';
  const localDest = args[2] || '';
  if (scenario === 'pull_fail') fail('adb: error: remote object does not exist', 1);
  if (!localDest) fail('Missing local destination', 1);
  const stepMs = scenario === 'pull_slow' ? 400 : 20;
  let cancelled = false;
  process.on('SIGTERM', () => { cancelled = true; process.exit(0); });
  const steps = [10, 50, 100];
  let i = 0;
  const tick = () => {
    if (cancelled) return;
    const pct = steps[i++];
    process.stdout.write(`[${String(pct).padStart(3, ' ')}%] ${remotePath}\n`);
    if (i < steps.length) {
      setTimeout(tick, stepMs);
      return;
    }
    if (remotePath.endsWith('/DCIM') || remotePath === '/sdcard' || !path.posix.basename(remotePath).includes('.')) {
      fs.mkdirSync(localDest, { recursive: true });
      fs.writeFileSync(path.join(localDest, 'fake.txt'), 'fake folder file\n');
    } else {
      fs.mkdirSync(path.dirname(localDest), { recursive: true });
      fs.writeFileSync(localDest, `Fake ADB content for ${remotePath}\n`);
    }
    process.exit(0);
  };
  setTimeout(tick, stepMs);
  return;
}

if (cmd === 'push') {
  const localPath = args[1] || '';
  const remotePath = args[2] || '';
  if (!fs.existsSync(localPath)) fail('adb: error: cannot stat local file', 1);
  const st = fs.statSync(localPath);
  process.stdout.write(`${localPath}: 1 file pushed, 0 skipped. (${st.size} bytes in 0.01s)\n`);
  process.exit(0);
}

if (cmd === 'install') {
  process.stdout.write('Performing Streamed Install\nSuccess\n');
  process.exit(0);
}

if (cmd === 'uninstall') {
  process.stdout.write('Success\n');
  process.exit(0);
}

if (cmd === 'reboot') {
  process.exit(0);
}

if (cmd === 'shell') {
  const shellCmd = args.slice(1).join(' ');
  if (shellCmd.includes('getprop ro.build.version.release')) {
    process.stdout.write('14\n');
    process.exit(0);
  }
  if (shellCmd.includes('getprop ro.build.id')) {
    process.stdout.write('AP2A.240805.005\n');
    process.exit(0);
  }
  if (shellCmd.includes('dumpsys battery')) {
    process.stdout.write('Current Battery Service state:\n  AC powered: false\n  USB powered: true\n  status: 2\n  level: 92\n');
    process.exit(0);
  }
  if (shellCmd.includes('df -k')) {
    process.stdout.write('Filesystem     1K-blocks     Used Available Use% Mounted on\n/dev/fuse      125000000 62500000  62500000  50% /storage/emulated\n');
    process.exit(0);
  }
  if (shellCmd.includes('pm list packages -3')) {
    process.stdout.write('package:com.DefaultCompany.UnityGame\npackage:com.example.demo\n');
    process.exit(0);
  }
  if (shellCmd.includes('pm list packages -s')) {
    process.stdout.write('package:com.android.settings\n');
    process.exit(0);
  }
  if (shellCmd.includes('monkey') || shellCmd.includes('am force-stop') || shellCmd.includes('rm -rf')) {
    process.exit(0);
  }
  if (shellCmd.startsWith('ls -1Ap')) {
    process.stdout.write('DCIM/\nDownload/\nplayer.log\nconfig.json\n');
    process.exit(0);
  }
  if (shellCmd.includes("stat -c '%s %Y %F'")) {
    process.stdout.write('128 1764650000 regular file\n');
    process.exit(0);
  }
  if (shellCmd.includes("stat -c '%s %Y'")) {
    process.stdout.write('128 1764650000\n');
    process.exit(0);
  }
  if (shellCmd.includes("stat -c '%s'")) {
    if (shellCmd.includes('existing.txt')) {
      process.stdout.write('10\n');
      process.exit(0);
    }
    if (scenario === 'push_mismatch') {
      process.stdout.write('1\n');
      process.exit(0);
    }
    if (shellCmd.includes('pushed') || shellCmd.includes('test')) {
      process.stdout.write('12\n');
      process.exit(0);
    }
    fail('stat: No such file or directory', 1);
  }
  if (shellCmd.includes("ip -f inet addr show wlan0") || shellCmd.includes("ip route get 1.1.1.1") || shellCmd.includes("getprop dhcp.wlan0.ipaddress")) {
    process.stdout.write('192.168.1.50\n');
    process.exit(0);
  }
  if (shellCmd.includes('com.genymobile.scrcpy.Server')) {
    const scidM = /scid=([0-9a-fA-F]+)/.exec(shellCmd);
    const scid = scidM ? scidM[1] : '00000000';
    const fwdDir = process.env.FAKE_SCRCPY_STATE_DIR || os.tmpdir();
    const portFile = path.join(fwdDir, `fake-scrcpy-${scid}.port`);
    const port = fs.existsSync(portFile) ? parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10) : 27183;
    const ctrlLog = process.env.FAKE_SCRCPY_CTRL_LOG || '';

    let connCount = 0;
    let controlSock = null;
    const srv = net.createServer((sock) => {
      connCount++;
      if (connCount === 1) {
        // Video socket: dummy byte + 64B name + 4B codec + 12B session + config + keyframe + delta
        const nameBuf = Buffer.alloc(64);
        Buffer.from('Pixel 7', 'utf8').copy(nameBuf);
        const codecBuf = Buffer.from('h264', 'ascii');
        const sessBuf = Buffer.alloc(12);
        sessBuf[0] = 0x80;
        sessBuf.writeUInt32BE(360, 4);
        sessBuf.writeUInt32BE(800, 8);

        const cfgPayload = Buffer.from('000000016742c0298d6816867f0000000168ce3880', 'hex');
        const cfgHdr = Buffer.alloc(12);
        cfgHdr.writeBigUInt64BE(1n << 62n, 0);
        cfgHdr.writeUInt32BE(cfgPayload.length, 8);

        const keyPayload = Buffer.from('0000000165b80004000011223344', 'hex');
        const keyHdr = Buffer.alloc(12);
        keyHdr.writeBigUInt64BE((1n << 61n) | 1000n, 0);
        keyHdr.writeUInt32BE(keyPayload.length, 8);

        const deltaPayload = Buffer.from('0000000161e00020aabbccdd', 'hex');
        const deltaHdr = Buffer.alloc(12);
        deltaHdr.writeBigUInt64BE(17666n, 0);
        deltaHdr.writeUInt32BE(deltaPayload.length, 8);

        sock.write(Buffer.concat([
          Buffer.from([0x00]),
          nameBuf,
          codecBuf,
          sessBuf,
          cfgHdr, cfgPayload,
          keyHdr, keyPayload,
          deltaHdr, deltaPayload,
        ]));
      } else {
        controlSock = sock;
        sock.on('data', (chunk) => {
          if (ctrlLog) {
            fs.appendFileSync(ctrlLog, chunk.toString('hex') + '\n');
          }
        });
      }
    });
    srv.listen(port, '127.0.0.1', () => {
      process.stdout.write('[server] INFO: Device: [Google] Pixel 7 (Android 14)\n');
    });
    const shutdown = () => {
      try { if (controlSock) controlSock.destroy(); } catch {}
      srv.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 100);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
    return;
  }
  if (shellCmd.includes('dd if=') && shellCmd.includes('base64')) {
    const sample = Buffer.from('Fake Android file content for preview\n', 'utf8').toString('base64');
    process.stdout.write(sample + '\n');
    process.exit(0);
  }
}

fail(`Unhandled fake-adb command: ${rawArgs.join(' ')}`, 1);
