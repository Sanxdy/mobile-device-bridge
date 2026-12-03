// Test preload: installs the fetch/EventSource/desktopApp stub into the PAGE
// before index.html's own scripts run. contextIsolation is false for this test
// window only, so the preload and the page share one global scope.
'use strict';
const { stubScript } = require('./test-udv-stub.cjs');

try {
  // eslint-disable-next-line no-eval
  (0, eval)(stubScript());
  if (typeof window !== 'undefined') window.__stubInstalled = true;
} catch (err) {
  console.error('[test-preload] stub install failed:', err);
}
