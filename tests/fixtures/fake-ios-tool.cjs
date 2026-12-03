#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const rawArgs = process.argv.slice(2);
const udidIdx = rawArgs.indexOf('--udid');
let udid = null;
const args = [];
for (let i = 0; i < rawArgs.length; i++) {
  if (i === udidIdx) { udid = rawArgs[i + 1] || null; i++; continue; }
  args.push(rawArgs[i]);
}

const scenarioEnv = process.env.IOS_TOOL_SCENARIO || process.env.IOS_FAKE_SCENARIO || 'happy';
let scenarioName = scenarioEnv;
let scenarioConfig = {};
if (scenarioEnv.endsWith('.json') && fs.existsSync(scenarioEnv)) {
  try {
    scenarioConfig = JSON.parse(fs.readFileSync(scenarioEnv, 'utf8'));
    scenarioName = scenarioConfig.scenario || 'custom';
  } catch {
    scenarioConfig = {};
  }
}

const rootDir = process.env.IOS_TOOL_ROOT ? path.resolve(process.env.IOS_TOOL_ROOT) : null;
function getFakeFsDir() {
  if (!rootDir) return null;
  const dir = path.join(rootDir, 'fake-device-fs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function fail(stderrMsg, code = 1) {
  process.stderr.write(stderrMsg + '\n');
  process.exit(code);
}

// 1. Version & Help
if (args[0] === 'version' || args[0] === '--version') {
  process.stdout.write('11.67.2\n');
  process.exit(0);
}

if (args.includes('--help')) {
  if (scenarioName === 'tool_contract_mismatch' && args[0] === 'developer') {
    fail('Error: No such command "core-device".', 2);
  }
  process.stdout.write(`Usage: pymobiledevice3 ${args[0] || ''} [OPTIONS]\n`);
  process.exit(0);
}

// Global failure scenarios
if (scenarioName === 'timeout') {
  setTimeout(() => process.exit(0), 60000);
  return;
}

const cmd = args[0] || '';
const sub = args[1] || '';

if (cmd === 'usbmux' && sub === 'list') {
  if (scenarioName === 'empty') {
    process.stdout.write('[]\n');
    process.exit(0);
  }
  const devices = scenarioConfig.devices || [
    {
      UniqueDeviceID: '00008110-0011223344556677',
      DeviceName: "Sandy's iPhone",
      ProductType: 'iPhone14,5',
      ProductVersion: '18.2',
      ConnectionType: 'USB',
      paired: scenarioName !== 'unpaired',
    },
    {
      UniqueDeviceID: '00008120-AABBCCDDEEFF0011',
      DeviceName: 'QA iPad',
      ProductType: 'iPad13,4',
      ProductVersion: '17.5',
      ConnectionType: 'Network',
      paired: true,
    },
  ];
  process.stdout.write(JSON.stringify(devices) + '\n');
  process.exit(0);
}

if (cmd === 'lockdown') {
  if (scenarioName === 'unpaired') fail('InvalidHostID: Device is not paired. Trust this computer.');
  if (scenarioName === 'locked') fail('PasswordProtected: Device is locked.');
  if (sub === 'info') {
    process.stdout.write(JSON.stringify({
      DeviceName: "Sandy's iPhone",
      ProductType: 'iPhone14,5',
      ProductVersion: scenarioName === 'ios27' ? '27.0' : '26.7.3',
      BuildVersion: '22C152',
      UniqueDeviceID: udid || '00008110-0011223344556677',
      SerialNumber: 'F2LZN1234567',
      ConnectionType: 'USB',
    }) + '\n');
    process.exit(0);
  }
  if (sub === 'get' && args[2] === 'com.apple.mobile.battery') {
    process.stdout.write(JSON.stringify({
      BatteryCurrentCapacity: 87,
      BatteryIsCharging: true,
      ExternalChargeCapable: true,
    }) + '\n');
    process.exit(0);
  }
  if (sub === 'get' && args[2] === 'com.apple.disk_usage') {
    process.stdout.write(JSON.stringify({
      TotalDiskCapacity: 128000000000,
      TotalDataAvailable: 54000000000,
    }) + '\n');
    process.exit(0);
  }
  if (sub === 'pair' || sub === 'wifi-connections') {
    process.stdout.write(JSON.stringify({ ok: true }) + '\n');
    process.exit(0);
  }
}

if (cmd === 'amfi') {
  if (sub === 'developer-mode-status') {
    const enabled = scenarioName !== 'devmode_off';
    process.stdout.write(JSON.stringify({ enabled }) + '\n');
    process.exit(0);
  }
  if (sub === 'reveal-developer-mode') {
    process.stdout.write('Developer Mode switch revealed in Settings.\n');
    process.exit(0);
  }
}

if (cmd === 'mounter') {
  if (sub === 'list') {
    const mounted = scenarioName !== 'ddi_missing';
    process.stdout.write(JSON.stringify(mounted ? [{ IsMounted: true }] : []) + '\n');
    process.exit(0);
  }
  if (sub === 'auto-mount') {
    process.stdout.write('DeveloperDiskImage mounted successfully.\n');
    process.exit(0);
  }
}

if (cmd === 'diagnostics' && sub === 'restart') {
  process.stdout.write('Device restarted.\n');
  process.exit(0);
}

if (cmd === 'syslog' && sub === 'live') {
  let processFilter = null;
  const matches = [];
  for (let i = 2; i < args.length; i++) {
    if (args[i] === '-pn' && args[i + 1]) { processFilter = args[i + 1]; i++; }
    else if ((args[i] === '-m' || args[i] === '-mi') && args[i + 1]) { matches.push(args[i + 1].toLowerCase()); i++; }
  }
  const sampleLines = [
    { timestamp: new Date().toISOString(), process: 'UnityApp', pid: 412, level: 'Default', subsystem: 'com.unity3d', category: 'Player', message: 'UnityEngine initialized' },
    { timestamp: new Date().toISOString(), process: 'SpringBoard', pid: 55, level: 'Info', subsystem: 'com.apple.SpringBoard', category: 'Home', message: 'Screen awake' },
    { timestamp: new Date().toISOString(), process: 'UnityApp', pid: 412, level: 'Error', subsystem: 'com.unity3d', category: 'Network', message: 'Unity socket connected' },
  ];
  let idx = 0;
  const emit = () => {
    const line = sampleLines[idx % sampleLines.length];
    idx++;
    if (processFilter && line.process !== processFilter) return;
    if (matches.length && !matches.some((m) => line.message.toLowerCase().includes(m))) return;
    process.stdout.write(JSON.stringify(line) + '\n');
  };
  emit();
  const timer = setInterval(emit, 20);
  process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
  process.on('SIGINT', () => { clearInterval(timer); process.exit(0); });
  return;
}

if (cmd === 'apps') {
  if (sub === 'list') {
    process.stdout.write(JSON.stringify({
      'com.sanxdy.unitygame': {
        CFBundleIdentifier: 'com.sanxdy.unitygame',
        CFBundleDisplayName: 'Unity Demo',
        CFBundleShortVersionString: '1.2.0',
        CFBundleExecutable: 'UnityDemo',
        ApplicationType: 'User',
      },
      'com.example.flutterapp': {
        CFBundleIdentifier: 'com.example.flutterapp',
        CFBundleDisplayName: 'Flutter Tool',
        CFBundleShortVersionString: '0.9.1',
        CFBundleExecutable: 'Runner',
        ApplicationType: 'User',
      },
      'com.apple.mobilesafari': {
        CFBundleIdentifier: 'com.apple.mobilesafari',
        CFBundleDisplayName: 'Safari',
        CFBundleShortVersionString: '18.0',
        CFBundleExecutable: 'MobileSafari',
        ApplicationType: 'System',
      },
    }) + '\n');
    process.exit(0);
  }
  if (sub === 'install') {
    if (scenarioName === 'signing_rejected') {
      fail('CodeSigningError: A valid provisioning profile for this executable was not found (0xe8008015).');
    }
    process.stdout.write(JSON.stringify({ bundleId: 'com.sanxdy.unitygame' }) + '\n');
    process.exit(0);
  }
  if (sub === 'uninstall') {
    process.stdout.write('Uninstalled.\n');
    process.exit(0);
  }
}

if (cmd === 'afc' && sub === 'pull') {
  const remotePath = args[2] || '';
  const localDest = args[3] || '';
  const recursive = args.includes('-r');
  if (!localDest) fail('Missing local destination', 1);

  const slow = process.env.IOS_FAKE_SLOW_PULL === '1' || scenarioName === 'slow_pull';
  const stepMs = slow ? 400 : 25;
  let cancelled = false;
  process.on('SIGTERM', () => { cancelled = true; process.exit(0); });

  const steps = [10, 50, 100];
  let i = 0;
  const tick = () => {
    if (cancelled) return;
    const pct = steps[i++];
    process.stderr.write(`Pulling ${path.posix.basename(remotePath) || 'media'}: ${pct}%\n`);
    if (i < steps.length) {
      setTimeout(tick, stepMs);
      return;
    }
    if (recursive) {
      fs.mkdirSync(localDest, { recursive: true });
      fs.writeFileSync(path.join(localDest, 'IMG_0001.JPG'), 'FAKE_JPEG_DATA');
    } else {
      fs.mkdirSync(path.dirname(localDest), { recursive: true });
      fs.writeFileSync(localDest, `Fake AFC content for ${remotePath}\n`);
    }
    process.exit(0);
  };
  setTimeout(tick, stepMs);
  return;
}

if (cmd === 'developer') {
  if (scenarioName === 'devmode_off') fail('DeveloperModeIsNotEnabledError: Developer Mode is disabled.');
  if (scenarioName === 'ddi_missing') fail('InvalidServiceError: DeveloperDiskImage not mounted.');
  if (scenarioName === 'tunnel_required') fail('RemoteServiceDiscoveryError: tunnel is required for iOS 17+.');

  const action = args[2] || '';
  if (sub === 'core-device') {
    if (action === 'launch-application') {
      process.stdout.write(JSON.stringify({ pid: 9001 }) + '\n');
      process.exit(0);
    }
    if (action === 'list-processes') {
      process.stdout.write(JSON.stringify([
        { pid: 9001, name: 'UnityDemo', bundleId: 'com.sanxdy.unitygame', executable: '/private/var/containers/Bundle/Application/UnityDemo.app/UnityDemo' },
      ]) + '\n');
      process.exit(0);
    }
    if (action === 'send-signal-to-process') {
      process.stdout.write('Signal sent.\n');
      process.exit(0);
    }
    if (action === 'list-directory') {
      const domain = args[3];
      if (domain === 'systemCrashLogs') {
        process.stdout.write(JSON.stringify([
          { name: 'UnityDemo-2026-12-02.ips', isDir: false, size: 4096, mtime: 1764650000 },
        ]) + '\n');
        process.exit(0);
      }
      const fakeDir = getFakeFsDir();
      const entries = [
        { name: 'Documents', isDir: true, size: 0, mtime: 1764650000 },
        { name: 'player.log', isDir: false, size: 128, mtime: 1764650000 },
        { name: 'Info.plist', isDir: false, size: 96, mtime: 1764650000 },
        { name: 'clip.mp4', isDir: false, size: 1500000, mtime: 1764650000 },
      ];
      if (fakeDir) {
        for (const f of fs.readdirSync(fakeDir)) {
          if (!entries.some((e) => e.name === f)) {
            const st = fs.statSync(path.join(fakeDir, f));
            entries.push({ name: f, isDir: st.isDirectory(), size: st.size, mtime: Math.floor(st.mtimeMs / 1000) });
          }
        }
      }
      process.stdout.write(JSON.stringify(entries) + '\n');
      process.exit(0);
    }
    if (action === 'stat') {
      const relPath = args[4] || '';
      const fakeDir = getFakeFsDir();
      if (fakeDir) {
        const candidate = path.join(fakeDir, path.basename(relPath));
        if (fs.existsSync(candidate)) {
          const st = fs.statSync(candidate);
          const reportedSize = scenarioName === 'size_mismatch' ? st.size + 10 : st.size;
          process.stdout.write(JSON.stringify({ size: reportedSize, mtime: Math.floor(st.mtimeMs / 1000), isDir: st.isDirectory() }) + '\n');
          process.exit(0);
        }
      }
      if (relPath === 'player.log' || relPath === 'Documents/player.log') {
        process.stdout.write(JSON.stringify({ size: 128, mtime: 1764650000, isDir: false }) + '\n');
        process.exit(0);
      }
      if (relPath === 'clip.mp4') {
        process.stdout.write(JSON.stringify({ size: 1500000, mtime: 1764650000, isDir: false }) + '\n');
        process.exit(0);
      }
      fail('NoSuchFile: File does not exist.', 1);
    }
    if (action === 'read-file') {
      const relPath = args[4] || '';
      const outIdx = args.indexOf('-o');
      const outPath = outIdx !== -1 ? args[outIdx + 1] : null;
      if (!outPath) fail('Missing -o output path', 1);
      const fakeDir = getFakeFsDir();
      const candidate = fakeDir ? path.join(fakeDir, path.basename(relPath)) : null;
      if (candidate && fs.existsSync(candidate)) {
        fs.copyFileSync(candidate, outPath);
      } else if (relPath.endsWith('.plist')) {
        fs.writeFileSync(outPath, '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Env</key><string>Dev</string></dict></plist>\n');
      } else if (relPath.endsWith('.mp4')) {
        const buf = Buffer.alloc(1500000, 0x41);
        Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]).copy(buf, 0);
        fs.writeFileSync(outPath, buf);
      } else {
        fs.writeFileSync(outPath, 'Fake file content for ' + relPath + '\n');
      }
      process.exit(0);
    }
    if (action === 'write-file') {
      const relPath = args[4] || '';
      const localPath = args[5] || '';
      const fakeDir = getFakeFsDir();
      if (fakeDir && localPath && fs.existsSync(localPath)) {
        fs.copyFileSync(localPath, path.join(fakeDir, path.basename(relPath)));
      }
      process.stdout.write('Written.\n');
      process.exit(0);
    }
    if (action === 'remove') {
      const relPath = args[4] || '';
      const fakeDir = getFakeFsDir();
      if (fakeDir) {
        const candidate = path.join(fakeDir, path.basename(relPath));
        if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
      }
      process.stdout.write('Removed.\n');
      process.exit(0);
    }
    if (action === 'screen-capture' && args[3] === 'screenshot') {
      const outPath = args[4];
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
      fs.writeFileSync(outPath, png);
      process.exit(0);
    }
    if (action === 'display') {
      const displaySub = args[3] || '';
      if (displaySub === 'get-media-support-info') {
        const supportedFeatures = scenarioName === 'ios27' || scenarioName === 'mirror_timeout' ? 1 : 0;
        process.stdout.write(JSON.stringify({ supportedFeatures }) + '\n');
        process.exit(0);
      }
      if (displaySub === 'get-media-stream-server-status') {
        process.stdout.write(JSON.stringify({ running: false, sessions: [] }) + '\n');
        process.exit(0);
      }
      if (displaySub === 'serve-web') {
        const portIdx = args.indexOf('--http-port');
        const port = portIdx !== -1 ? args[portIdx + 1] : '8100';
        if (scenarioName !== 'mirror_timeout') {
          process.stdout.write(`Listening on http://127.0.0.1:${port}\n`);
        }
        const keepAlive = setInterval(() => {}, 10000);
        process.on('SIGTERM', () => { clearInterval(keepAlive); process.exit(0); });
        process.on('SIGINT', () => { clearInterval(keepAlive); process.exit(0); });
        return;
      }
    }
  }
}

fail(`Unhandled fake-ios-tool command: ${args.join(' ')}`, 1);
