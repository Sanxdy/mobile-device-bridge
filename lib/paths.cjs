'use strict';

const os = require('os');
const path = require('path');

function getAppDataRoot() {
  if (process.env.UDV_DATA_DIR) {
    return path.resolve(process.env.UDV_DATA_DIR);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'unity-device-viewer');
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'unity-device-viewer');
  }
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(dataHome, 'unity-device-viewer');
}

function getPreviewDir() {
  return path.join(getAppDataRoot(), 'unity-device-preview-cache');
}

function getPulledDir() {
  return path.join(getAppDataRoot(), 'pulled');
}

function getPlatformToolsDir() {
  if (process.env.ADB_INSTALL_DIR) {
    return path.resolve(process.env.ADB_INSTALL_DIR);
  }
  return path.join(getAppDataRoot(), 'platform-tools');
}

function getIosRoot() {
  if (process.env.IOS_TOOL_ROOT) {
    return path.resolve(process.env.IOS_TOOL_ROOT);
  }
  return getAppDataRoot();
}

function getIosVenvDir() {
  return path.join(getIosRoot(), 'pymd-venv');
}

function getScrcpyDir() {
  if (process.env.SCRCPY_INSTALL_DIR) {
    return path.resolve(process.env.SCRCPY_INSTALL_DIR);
  }
  return path.join(getAppDataRoot(), 'scrcpy');
}

module.exports = {
  getAppDataRoot,
  getPreviewDir,
  getPulledDir,
  getPlatformToolsDir,
  getIosRoot,
  getIosVenvDir,
  getScrcpyDir,
};
