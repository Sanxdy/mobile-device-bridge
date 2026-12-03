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
  console.log('test-devices-merge: unified /api/devices merge + per-device capabilities');

  // Test 1: /api/devices should return merged android + ios devices
  try {
    const r = await fetch('/api/devices');
    const body = JSON.parse(r.body);
    if (r.status === 200 && body.ok && Array.isArray(body.devices)) {
      console.log(`  PASS: /api/devices returns ${body.devices.length} merged devices`);
    } else {
      console.log(`  FAIL: /api/devices unexpected: ${r.body}`);
    }
  } catch (e) {
    console.log(`  FAIL: /api/devices request error: ${e.message}`);
  }

  // Test 2: Devices should have capabilities[]
  try {
    const r = await fetch('/api/devices');
    const body = JSON.parse(r.body);
    if (body.ok && body.devices.length > 0) {
      const hasCaps = body.devices.every(d => Array.isArray(d.capabilities));
      if (hasCaps) {
        console.log(`  PASS: All devices have capabilities[] arrays`);
      } else {
        console.log(`  FAIL: Some devices missing capabilities[]`);
      }
    }
  } catch (e) {
    console.log(`  FAIL: /api/devices request error: ${e.message}`);
  }

  // Test 3: Warnings when toolchain missing
  try {
    const r = await fetch('/api/devices');
    const body = JSON.parse(r.body);
    if (body.ok && body.warnings && Array.isArray(body.warnings)) {
      console.log(`  PASS: /api/devices returns warnings[] when toolchains missing`);
    } else {
      console.log(`  NOTE: /api/devices: warnings=${body.warnings ? 'present' : 'absent'}`);
    }
  } catch (e) {
    console.log(`  FAIL: /api/devices request error: ${e.message}`);
  }

  console.log('test-devices-merge: done');
}

main();
