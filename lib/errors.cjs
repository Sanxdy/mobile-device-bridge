'use strict';

const ERROR_STATUS = {
  INVALID_INPUT: 400,
  PATH_DENIED: 400,
  NO_DEVICE: 409,
  DEVICE_OFFLINE: 409,
  ADB_UNAUTHORIZED: 409,
  DEVICE_LOCKED: 409,
  NOT_PAIRED: 409,
  DEVMODE_OFF: 409,
  DDI_MISSING: 409,
  TUNNEL_REQUIRED: 409,
  CONTAINER_ACCESS_DENIED: 403,
  SIGNING_REJECTED: 400,
  PERMISSION_DENIED: 409,
  TOOL_MISSING: 503,
  TOOL_CONTRACT_MISMATCH: 503,
  TOOL_ERROR: 500,
  TIMEOUT: 504,
  PULL_CANCELLED: 409,
  PULL_DISK_FULL: 507,
  MIRROR_UNSUPPORTED: 409,
  MIRROR_START_TIMEOUT: 504,
  MIRROR_EXITED: 500,
  PORT_UNAVAILABLE: 503,
  SIZE_MISMATCH: 500,
  NOT_FOUND: 404,
  INTERNAL_ERROR: 500,
};

function statusForCode(code, fallback = 500) {
  return ERROR_STATUS[code] || fallback;
}

function makeError(code, message, opts = {}) {
  const err = {
    ok: false,
    code: code || 'TOOL_ERROR',
    status: opts.status || statusForCode(code, 500),
    error: String(message || 'Operation failed.'),
  };
  if (opts.hint) err.hint = opts.hint;
  if (opts.output) err.output = opts.output;
  return err;
}

function mapAdbError(stderr, code) {
  const text = String(stderr || '');
  if (/unauthorized/i.test(text)) {
    return {
      code: 'ADB_UNAUTHORIZED',
      status: 409,
      message: 'Android device is unauthorized.',
      hint: 'Accept the USB debugging prompt on the phone.',
    };
  }
  if (/device offline/i.test(text) || /\boffline\b/i.test(text)) {
    return {
      code: 'DEVICE_OFFLINE',
      status: 409,
      message: 'Android device is offline.',
    };
  }
  if (/no devices\/emulators found|device .* not found|no devices/i.test(text)) {
    return {
      code: 'NO_DEVICE',
      status: 409,
      message: 'Android device not found. Check USB or TCP connection.',
    };
  }
  if (/INSTALL_PARSE_FAILED|INSTALL_FAILED_INVALID_APK|INSTALL_FAILED_NO_MATCHING_ABIS|INSTALL_FAILED_UPDATE_INCOMPATIBLE|NO_CERTIFICATES|signing/i.test(text)) {
    return {
      code: 'SIGNING_REJECTED',
      status: 400,
      message: text.trim() || 'APK installation was rejected by Android.',
    };
  }
  if (/Permission denied|EACCES|Operation not permitted/i.test(text)) {
    return {
      code: 'PERMISSION_DENIED',
      status: 409,
      message: text.trim() || 'Permission denied on Android device.',
    };
  }
  if (code === -1 && /timed out/i.test(text)) {
    return {
      code: 'TIMEOUT',
      status: 504,
      message: 'ADB command timed out.',
    };
  }
  return null;
}

function mapIosError(stderr, code) {
  const text = String(stderr || '');
  if (/PasswordProtected|DeviceLocked|locked/i.test(text)) {
    return { code: 'DEVICE_LOCKED', status: 409, message: 'Device is locked. Unlock it and try again.' };
  }
  if (/PairingDialogResponsePending|InvalidHostID|not paired|unpaired|Trust/i.test(text)) {
    return { code: 'NOT_PAIRED', status: 409, message: 'Device is not paired.', hint: 'Unlock the device and tap Trust' };
  }
  if (/DeveloperModeIsNotEnabled|Developer Mode|developer mode/i.test(text)) {
    return { code: 'DEVMODE_OFF', status: 409, message: 'Developer Mode is disabled on this device.' };
  }
  if (/InvalidServiceError|DeveloperDiskImage|DDI|ImageMounter|PersonalizedImage/i.test(text)) {
    return { code: 'DDI_MISSING', status: 409, message: 'Developer Disk Image is not mounted.' };
  }
  if (/tunnel|RSD|RemoteServiceDiscovery|tunneld/i.test(text)) {
    return { code: 'TUNNEL_REQUIRED', status: 409, message: 'iOS 17+ RSD tunnel is required for this operation.' };
  }
  if (/NoDeviceConnected|DeviceNotFound|MuxError|not found|Unable to find device/i.test(text)) {
    return { code: 'NO_DEVICE', status: 409, message: 'Device not found. Check USB or Wi-Fi connection.' };
  }
  if (/CodeSigning|signing|entitlement|valid provisioning|0xe800801/i.test(text)) {
    return { code: 'SIGNING_REJECTED', status: 400, message: text.trim() || 'App signature was rejected by iOS.' };
  }
  if (/ContainerLookupErrorDomain|rejected the file request/i.test(text)) {
    return {
      code: 'CONTAINER_ACCESS_DENIED',
      status: 403,
      message: 'This app container is locked by iOS (only debug/development-signed or File-Sharing apps allow container browsing). Switch to "Device Media" to browse /DCIM, /Downloads, and Photos.',
    };
  }
  if (/PermissionDenied|EACCES|Operation not permitted|AccessDenied/i.test(text)) {
    return { code: 'PERMISSION_DENIED', status: 409, message: text.trim() || 'Permission denied by device.' };
  }
  if (code === -1 && /timed out/i.test(text)) {
    return { code: 'TIMEOUT', status: 504, message: 'Tool command timed out.' };
  }
  return null;
}

module.exports = {
  ERROR_STATUS,
  statusForCode,
  makeError,
  mapAdbError,
  mapIosError,
};
