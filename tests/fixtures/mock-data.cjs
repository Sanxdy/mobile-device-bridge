'use strict';

const MOCK_DEVICES = [
  {
    id: 'android:emulator-5554',
    platform: 'android',
    name: 'Pixel 7',
    model: 'panther',
    osVersion: '14',
    connection: 'usb',
    state: 'device',
    capabilities: [
      'logs', 'files', 'files.sdcard', 'files.appPrivate', 'files.pullFolder',
      'apps', 'apps.install', 'apps.uninstall', 'screenshot', 'mirror', 'device.reboot',
      'adb.restart', 'adb.kill', 'connect.tcp',
    ],
    meta: { serial: 'emulator-5554', transport: 'usb', product: 'panther', device: 'panther' },
  },
  {
    id: 'ios:00008020-001268AE1141402E',
    platform: 'ios',
    name: 'iPad 8th Gen',
    model: 'iPad11,6',
    osVersion: '26.7.3',
    connection: 'usb',
    state: 'paired',
    capabilities: [
      'logs', 'files', 'files.media', 'files.container', 'files.appPrivate',
      'files.pullFolder', 'apps', 'apps.install', 'apps.uninstall',
      'screenshot', 'screenshot.rotate', 'crashlogs', 'device.reboot',
      'device.pair', 'device.devmode', 'device.ddi', 'device.wifi', 'mirror',
    ],
    meta: { udid: '00008020-001268AE1141402E', devMode: true, ddi: true, paired: true, tunnel: 'userspace' },
  },
];

const MOCK_SETUP = {
  ok: true,
  android: { ready: true, stage: 'ready', source: 'mock', version: '35.0.2', path: '/mock/adb', error: null, extras: {} },
  ios: { ready: true, stage: 'ready', source: 'mock', version: '11.67.2', path: '/mock/pymobiledevice3', error: null, extras: { python: '3.12.0', uv: '0.5.0', driverOk: true } },
};

function getMockInfo(deviceId) {
  const dev = MOCK_DEVICES.find((d) => d.id === deviceId) || MOCK_DEVICES[0];
  if (dev.platform === 'android') {
    return {
      ok: true,
      info: {
        id: dev.id,
        platform: 'android',
        name: dev.name,
        model: dev.model,
        osVersion: dev.osVersion,
        build: 'AP2A.240805.005',
        connection: dev.connection,
        state: dev.state,
        battery: { capacity: 92, charging: true, externalConnected: true },
        storage: { total: 128000000000, available: 64000000000 },
        capabilities: dev.capabilities,
        android: { serial: 'emulator-5554', product: 'panther', device: 'panther', transport: 'usb' },
        ios: null,
      },
    };
  }
  return {
    ok: true,
    info: {
      id: dev.id,
      platform: 'ios',
      name: dev.name,
      model: dev.model,
      osVersion: dev.osVersion,
      build: '23H131',
      connection: dev.connection,
      state: dev.state,
      battery: { capacity: 87, charging: true, externalConnected: true },
      storage: { total: 64000000000, available: 21000000000 },
      capabilities: dev.capabilities,
      android: null,
      ios: dev.meta,
    },
  };
}

const MOCK_APPS = {
  android: [
    { appId: 'com.DefaultCompany.UnityGame', name: 'UnityGame', version: '1.0.0', system: false },
    { appId: 'com.android.settings', name: 'Settings', version: '14', system: true },
  ],
  ios: [
    { appId: 'com.sanxdy.unitygame', name: 'Unity Demo', version: '1.2.0', system: false },
    { appId: 'com.apple.mobilesafari', name: 'Safari', version: '26.0', system: true },
  ],
};

const MOCK_FILES = [
  { name: 'DCIM', isDir: true, size: 0, mtime: 1764650000000 },
  { name: 'player.log', isDir: false, size: 256, mtime: 1764650000000 },
  { name: 'RPReplay_Final1764650000.mp4', isDir: false, size: 1024000, mtime: 1764650000000 },
];

module.exports = {
  MOCK_DEVICES,
  MOCK_SETUP,
  getMockInfo,
  MOCK_APPS,
  MOCK_FILES,
};
