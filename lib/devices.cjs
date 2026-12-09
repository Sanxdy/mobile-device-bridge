'use strict';

const android = require('./android.cjs');
const ios = require('./ios.cjs');
const { makeError } = require('./errors.cjs');

const ID_RE = /^[A-Za-z0-9._:-]+$/;
const CAP_TTL_MS = 5000;
const deviceCache = new Map();

function getAdapter(platform) {
  if (platform === 'android') return android;
  if (platform === 'ios') return ios;
  return null;
}

function resolveDevice(deviceId) {
  const s = String(deviceId || '').trim();
  if (!s || !ID_RE.test(s)) return null;
  const idx = s.indexOf(':');
  if (idx <= 0) return null;
  const platform = s.slice(0, idx);
  const nativeId = s.slice(idx + 1);
  const adapter = getAdapter(platform);
  if (!adapter || !nativeId) return null;
  return { adapter, platform, nativeId, deviceId: s };
}

function isConnectedState(d) {
  return d.state === 'device' || d.state === 'paired';
}

function sortDevices(devices) {
  return devices.sort((a, b) => {
    const aConn = isConnectedState(a) ? 0 : 1;
    const bConn = isConnectedState(b) ? 0 : 1;
    if (aConn !== bConn) return aConn - bConn;
    if (a.platform !== b.platform) return a.platform === 'android' ? -1 : 1;
    return String(a.name || a.id).localeCompare(String(b.name || b.id));
  });
}

async function listDevices({ platform } = {}) {
  const targets = [];
  if (!platform || platform === 'android') targets.push({ platform: 'android', promise: android.listDevices() });
  if (!platform || platform === 'ios') targets.push({ platform: 'ios', promise: ios.listDevices() });

  const settled = await Promise.allSettled(targets.map((t) => t.promise));
  const devices = [];
  const warnings = [];

  for (let i = 0; i < settled.length; i++) {
    const res = settled[i];
    const plat = targets[i].platform;
    if (res.status === 'fulfilled') {
      const list = Array.isArray(res.value) ? res.value : [];
      for (const d of list) {
        deviceCache.set(d.id, { at: Date.now(), device: d });
        devices.push(d);
      }
    } else {
      const err = res.reason || {};
      warnings.push({
        platform: plat,
        code: err.code || 'TOOL_ERROR',
        message: err.message || `Failed to list ${plat} devices.`,
      });
    }
  }

  sortDevices(devices);
  return { ok: true, devices, warnings };
}

async function getDevice(deviceId) {
  const resolved = resolveDevice(deviceId);
  if (!resolved) return makeError('INVALID_INPUT', 'Valid deviceId (platform:id) is required.');
  const { devices } = await listDevices({ platform: resolved.platform });
  const hit = devices.find((d) => d.id === resolved.deviceId);
  if (!hit) return makeError('NO_DEVICE', `Device ${resolved.deviceId} not found.`);
  return { ok: true, device: hit };
}

async function getCapabilities(deviceId) {
  const resolved = resolveDevice(deviceId);
  if (!resolved) return makeError('INVALID_INPUT', 'Valid deviceId (platform:id) is required.');

  const cached = deviceCache.get(resolved.deviceId);
  if (cached && Date.now() - cached.at < CAP_TTL_MS) {
    return { ok: true, capabilities: cached.device.capabilities, reasons: {} };
  }

  const res = await getDevice(resolved.deviceId);
  if (!res.ok) return res;
  const reasons = {};
  if (res.device.platform === 'android' && res.device.state !== 'device') {
    reasons.state = `Android device state is "${res.device.state}"`;
  } else if (res.device.platform === 'ios' && res.device.meta) {
    if (!res.device.meta.paired) reasons.paired = 'Device is not paired.';
    if (res.device.meta.devMode === false) reasons.devMode = 'Developer Mode is disabled.';
  }
  return { ok: true, capabilities: res.device.capabilities, reasons };
}

async function stopAllLogs() {
  await Promise.allSettled([android.stopLogs(), ios.stopLogs()]);
}

function clearAllLogs() {
  android.clearLogs();
  ios.clearLogs();
}

function cleanup() {
  android.stopLogs().catch(() => {});
  ios.stopLogs().catch(() => {});
  android.cleanupAllMirrors();
  ios.cleanupAllMirrors();
}

module.exports = {
  ID_RE,
  getAdapter,
  resolveDevice,
  listDevices,
  getDevice,
  getCapabilities,
  stopAllLogs,
  clearAllLogs,
  cleanup,
};
