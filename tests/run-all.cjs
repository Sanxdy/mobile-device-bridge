#!/usr/bin/env node
'use strict';

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// Ensure tests dir exists
const testsDir = path.join(__dirname);
const allTests = [
  'test-devices-merge.cjs',
  'test-android-routes.cjs',
  'test-android-mirror.cjs',
  'test-ios-routes.cjs',
  'test-frontend-lifecycle.cjs',
];

let passed = 0;
let failed = 0;

function runTest(name) {
  return new Promise((resolve) => {
    const proc = spawn('node', [path.join(testsDir, name)], {
      cwd: testsDir,
      env: {
        ...process.env,
        UDV_MOCK: '1',
        ADB_BIN: path.join(testsDir, 'fixtures', 'fake-adb.cjs'),
        IOS_TOOL_BIN: path.join(testsDir, 'fixtures', 'fake-ios-tool.cjs'),
        IOS_TOOL_ROOT: fs.mkdtempSync(path.join('/tmp', 'udv-ios-root')),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (d) => { stdout += d; });
    proc.stderr.on('data', (d) => { stderr += d; });

    proc.on('close', (code) => {
      if (code === 0) {
        console.log(`  PASS: ${name}`);
        passed++;
      } else {
        console.log(`  FAIL: ${name} (exit code ${code})`);
        if (stderr.trim()) console.log(`    stderr: ${stderr.trim().slice(0, 200)}`);
        failed++;
      }
      resolve();
    });

    proc.on('error', (err) => {
      console.log(`  ERROR: ${name} - ${err.message}`);
      failed++;
      resolve();
    });
  });
}

async function main() {
  console.log('Running unity-device-viewer QA test suite...\n');

  for (const test of allTests) {
    try {
      await runTest(test);
    } catch (e) {
      console.log(`  FAIL: ${name} - ${e.message}`);
      failed++;
    }
  }

  console.log(`\n${passed} passed, ${failed} failed out of ${allTests.length} suites`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
