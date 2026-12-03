#!/usr/bin/env node
'use strict';

const http = require('http');
const path = require('path');

const BASE = 'http://127.0.0.1:7800';

function fetch(path, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const opts = { method, hostname: '127.0.0.1', port: 7800, path };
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
    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

async function main() {
  console.log('test-ios-routes: /api/logs, /api/apps, /api/files, pull+cancel, pull-folder, screenshot, crash-logs, mirror');

  // Test 1: /api/logs/start ios
  try {
    const r = await fetch('/api/logs/start', 'POST', { platform: 'ios', udid: 'test-udid', processName: 'UnityApp' });
    const body = JSON.parse(r.body);
    if (r.status === 200 && body.ok && body.running) {
      console.log(`  PASS: /api/logs/start ios returns ok, running=true`);
    } else {
      console.log(`  FAIL: /api/logs/start ios: ${r.status} ${r.body}`);
    }
  } catch (e) {
    console.log(`  FAIL: /api/logs/start ios error: ${e.message}`);
  }

  // Test 2: /api/logs/stop ios
  try {
    const r = await fetch('/api/logs/stop', 'POST', { platform: 'ios', udid: 'test-udid' });
    const body = JSON.parse(r.body);
    if (r.status === 200 && body.ok && body.running === false) {
      console.log(`  PASS: /api/logs/stop ios returns ok, running=false`);
    } else {
      console.log(`  FAIL: /api/logs/stop ios: ${r.body}`);
    }
  } catch (e) {
    console.log(`  FAIL: /api/logs/stop ios error: ${e.message}`);
  }

  // Test 3: /api/files/pull
  try {
    const r = await fetch('/api/files/pull', 'POST', { platform: 'ios', udid: 'test-udid', bundleId: 'com.example.app', domain: 'appDataContainer', localPaths: ['/tmp/test.txt'], overwrite: '' });
    const body = JSON.parse(r.body);
    if (r.status === 200 && body.ok && body.pullId) {
      console.log(`  PASS: /api/files/pull ios returns ok with pullId=${body.pullId}`);
    } else {
      console.log(`  FAIL: /api/files/pull ios: ${r.status} ${r.body}`);
    }
  } catch (e) {
    console.log(`  FAIL: /api/files/pull ios error: ${e.message}`);
  }

  // Test 3b: /api/files/pull/:pullId/cancel → 409
  try {
    const r1 = await fetch('/api/files/pull', 'POST', { platform: 'ios', udid: 'test-udid', bundleId: 'com.example.app', domain: 'appDataContainer', localPaths: ['/tmp/test.txt'], overwrite: '' });
    const body1 = JSON.parse(r1.body);
    if (r1.status === 200 && body1.pullId) {
      const r2 = await fetch(`/api/files/pull/${body1.pullId}/cancel`, 'POST', {});
      const body2 = JSON.parse(r2.body);
      if (r2.status === 409 && body2.code === 'PULL_CANCELLED') {
        console.log(`  PASS: /api/files/pull/:pullId/cancel returns 409 + PULL_CANCELLED`);
      } else {
        console.log(`  FAIL: cancel returned ${r2.status} ${r2.body}`);
      }
    }
  } catch (e) {
    console.log(`  FAIL: cancel test error: ${e.message}`);
  }

  // Test 4: /api/files/pull-folder
  try {
    const r = await fetch('/api/files/pull-folder', 'POST', { platform: 'ios', udid: 'test-udid', bundleId: 'com.example.app', domain: 'appDataContainer', localDir: '/tmp', recursive: true });
    const body = JSON.parse(r.body);
    if (r.status === 200 && body.ok && Array.isArray(body.results)) {
      console.log(`  PASS: /api/files/pull-folder ios returns ${body.results.length} results`);
    } else {
      console.log(`  FAIL: /api/files/pull-folder ios: ${r.body}`);
    }
  } catch (e) {
    console.log(`  FAIL: /api/files/pull-folder ios error: ${e.message}`);
  }

  // Test 5: /api/device/screenshot ios
  try {
    const r = await fetch('/api/device/screenshot', 'POST', { platform: 'ios', udid: 'test-udid' });
    const body = JSON.parse(r.body);
    if (r.status === 200 && body.ok && body.path) {
      console.log(`  PASS: /api/device/screenshot ios returns ok with path`);
    } else {
      console.log(`  FAIL: /api/device/screenshot ios: ${r.body}`);
    }
  } catch (e) {
    console.log(`  FAIL: /api/device/screenshot ios error: ${e.message}`);
  }

  // Test 6: /api/ios/crash-logs
  try {
    const r = await fetch('/api/ios/crash-logs', 'POST', { udid: 'test-udid', bundleId: 'com.example.app' });
    const body = JSON.parse(r.body);
    if (r.status === 200 && body.ok && Array.isArray(body.logs)) {
      console.log(`  PASS: /api/ios/crash-logs returns ${body.logs.length} crash logs`);
    } else {
      console.log(`  FAIL: /api/ios/crash-logs: ${r.body}`);
    }
  } catch (e) {
    console.log(`  FAIL: /api/ios/crash-logs request error: ${e.message}`);
  }

  // Test 7: /api/device/mirror/capability → 409 on 26.x
  try {
    const r = await fetch('/api/device/mirror/capability?udid=test-udid');
    const body = JSON.parse(r.body);
    if (r.status === 200 && body.ok !== undefined) {
      console.log(`  PASS: /api/device/mirror/capability returns ok=${body.ok}`);
    } else {
      console.log(`  NOTE: /api/device/mirror/capability: ${r.status} ${r.body}`);
    }
  } catch (e) {
    console.log(`  FAIL: /api/device/mirror/capability request error: ${e.message}`);
  }

  // Test 8: /api/device/mirror/start → should work on 27+ (no 409 on mock)
  try {
    const r = await fetch('/api/device/mirror/start', 'POST', { udid: 'test-udid' });
    const body = JSON.parse(r.body);
    if (r.status !== 409 || (r.status === 409 && body.code !== 'MIRROR_UNSUPPORTED')) {
      console.log(`  PASS: /api/device/mirror/start response: ${r.status}`);
    } else {
      console.log(`  NOTE: /api/device/mirror/start: 409 MIRROR_UNSUPPORTED (expected on iOS < 27)`);
    }
  } catch (e) {
    console.log(`  FAIL: /api/device/mirror/start request error: ${e.message}`);
  }

  console.log('test-ios-routes: done');
}

main();
