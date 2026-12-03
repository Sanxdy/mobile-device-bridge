#!/usr/bin/env node
'use strict';

const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = 7812;
const BASE = `http://127.0.0.1:${PORT}`;

function fetch(p, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const opts = { method, hostname: '127.0.0.1', port: PORT, path: p };
    if (body) {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.method = 'POST';
    }
    const req = http.request(opts, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { resolve({ status: res.statusCode, body: data }); });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function waitForHealth(timeoutMs = 10000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const r = await fetch('/api/health');
        if (r.status === 200) return resolve(JSON.parse(r.body));
      } catch {}
      if (Date.now() - start > timeoutMs) return reject(new Error('server did not become healthy'));
      setTimeout(tick, 150);
    };
    tick();
  });
}

async function main() {
  console.log('test-android-routes: logs, apps, files, adb connect/pair/tcpip, device actions');

  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      UDV_MOCK: '1',
      UDV_TEST_PORT: String(PORT),
      ADB_BIN: path.join(__dirname, 'fixtures', 'fake-adb.cjs'),
      IOS_TOOL_BIN: path.join(__dirname, 'fixtures', 'fake-ios-tool.cjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverErr = '';
  server.stderr.on('data', (d) => { serverErr += d.toString(); });
  let failures = 0;
  const pass = (name) => console.log(`  PASS: ${name}`);
  const fail = (name, detail) => { failures++; console.log(`  FAIL: ${name}: ${detail}`); };

  try {
    await waitForHealth();

    try {
      const r = await fetch('/api/logs/start', 'POST', { deviceId: 'android:RF8M91XXXXX', filters: { preset: 'all', tags: [] } });
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok && body.running) pass('/api/logs/start android returns ok, running=true');
      else fail('/api/logs/start android', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/logs/start android error', e.message); }

    try {
      const r = await fetch('/api/logs/stop', 'POST', {});
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok && body.running === false) pass('/api/logs/stop android returns ok, running=false');
      else fail('/api/logs/stop android', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/logs/stop android error', e.message); }

    try {
      const r = await fetch('/api/apps?deviceId=android%3ARF8M91XXXXX');
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok && Array.isArray(body.apps)) pass(`/api/apps returns ${body.apps.length} android apps`);
      else fail('/api/apps', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/apps request error', e.message); }

    try {
      const r = await fetch('/api/files/list', 'POST', { deviceId: 'android:RF8M91XXXXX', target: { kind: 'sdcard' }, path: '/sdcard' });
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok && Array.isArray(body.entries)) pass(`/api/files/list returns ${body.entries.length} android entries`);
      else fail('/api/files/list', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/files/list request error', e.message); }

    try {
      const r = await fetch('/api/device/screenshot', 'POST', { deviceId: 'android:RF8M91XXXXX' });
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok && (body.previewId || body.url)) pass('/api/device/screenshot returns ok with preview');
      else fail('/api/device/screenshot', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/device/screenshot request error', e.message); }

    try {
      const r = await fetch('/api/adb/kill', 'POST', {});
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok) pass('/api/adb/kill returns ok');
      else fail('/api/adb/kill', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/adb/kill request error', e.message); }

    try {
      const r = await fetch('/api/adb/restart', 'POST', {});
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok) pass('/api/adb/restart returns ok');
      else fail('/api/adb/restart', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/adb/restart request error', e.message); }

    try {
      const r = await fetch('/api/adb/connect', 'POST', { host: '192.168.1.50:5555' });
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok && body.host === '192.168.1.50:5555') pass('/api/adb/connect returns ok with resolved host');
      else fail('/api/adb/connect', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/adb/connect request error', e.message); }

    // New: pair success
    try {
      const r = await fetch('/api/adb/pair', 'POST', { host: '192.168.1.50:37123', code: '123456' });
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok && body.host === '192.168.1.50:37123' && /paired/i.test(body.output || '')) pass('/api/adb/pair returns ok with host and output');
      else fail('/api/adb/pair success', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/adb/pair success error', e.message); }

    // New: pair bad code -> non-2xx with reason
    try {
      const r = await fetch('/api/adb/pair', 'POST', { host: '192.168.1.50:37123', code: '000000' });
      const body = JSON.parse(r.body);
      const hasReason = body && (body.error || body.code || body.output);
      if (r.status >= 400 && body.ok === false && hasReason) pass('/api/adb/pair bad code returns non-2xx with reason');
      else fail('/api/adb/pair bad code', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/adb/pair bad code error', e.message); }

    // New: pair invalid code format -> 400
    try {
      const r = await fetch('/api/adb/pair', 'POST', { host: '192.168.1.50:37123', code: '12ab' });
      const body = JSON.parse(r.body);
      if (r.status === 400 && body.ok === false) pass('/api/adb/pair invalid code format returns 400');
      else fail('/api/adb/pair invalid code format', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/adb/pair invalid code format error', e.message); }

    // New: tcpip success
    try {
      const r = await fetch('/api/adb/tcpip', 'POST', { deviceId: 'android:RF8M91XXXXX', port: 5555 });
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok && body.port === 5555 && body.connectHost) pass('/api/adb/tcpip returns ok with port and connectHost');
      else fail('/api/adb/tcpip', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/adb/tcpip request error', e.message); }

    // New: connect with no devices present (adb connect works without device selection)
    try {
      const r = await fetch('/api/adb/connect', 'POST', { host: '10.0.0.5' });
      const body = JSON.parse(r.body);
      if (r.status === 200 && body.ok && body.host === '10.0.0.5:5555') pass('/api/adb/connect with no device selected normalizes host and succeeds');
      else fail('/api/adb/connect no-device', `${r.status} ${r.body}`);
    } catch (e) { fail('/api/adb/connect no-device error', e.message); }

  } finally {
    server.kill('SIGTERM');
    await new Promise((resolve) => server.once('close', resolve));
  }

  if (serverErr && failures) console.log(`  server stderr: ${serverErr.slice(0, 500)}`);
  console.log(`test-android-routes: ${failures ? 'FAIL' : 'done'}`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
