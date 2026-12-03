# unity-device-viewer — Design 2.0.0

Status: contract frozen for build · Owner: tech-lead · Target: `2.0.0` (MAJOR — new app)
Sources: `adb-logcat-viewer` 1.5.0 and `ios-device-viewer` 1.1.0 (both stay untouched)
New repo: `/Users/sandykusuma/OpenBot/Shared/unity-device-viewer`

---

## 1. Purpose and scope

One Electron app for Unity developers who test on Android **and** iOS/iPadOS: one window, one
installer, one device list, one log viewer, one file browser. The platform toolchains stay
separate behind adapters; the UI never talks to `adb` or `pymobiledevice3` directly.

In scope:

- Unified device list: Android (USB + TCP/IP) and iOS (USB + Wi-Fi) in one picker, each with a platform badge.
- Logs: Android `logcat` and iOS unified `syslog`, one viewer, platform-aware presets.
- Files: Android `/sdcard` + app-private; iOS Device Media (AFC) + App Container; list, preview (206), pull, pull-folder, push, delete.
- Apps: list, launch, terminate, install, uninstall for both platforms.
- Device: info, screenshot, reboot; Android Restart/Kill ADB and TCP connect; iOS Pair, Developer Mode, DDI, Wi-Fi sync, crash logs.
- Live mirror: iPadOS 27+ only (`serve-web`). No screenshot-polling fallback.

Out of scope for 2.0.0: split view, two log streams at once, iOS 27 mirror on iPadOS 26,
AirPlay capture, Android bugreport, iOS `.ipa` re-signing.

**Non-negotiable:** the two 1.x repos are read-only references. No file in
`/Users/sandykusuma/adb-logcat-viewer` or `/Users/sandykusuma/OpenBot/Shared/ios-device-viewer`
changes in this project.

---

## 2. Architecture decision

Keep the proven shape both apps already use: **Electron shell → detached Node HTTP+SSE server →
plain HTML/CSS/JS renderer**. Add one seam: a **device registry with platform adapters**.

```
┌───────────────────────────── Electron main ─────────────────────────────┐
│ single instance · port 7800 health/eviction · dialogs · quit cleanup    │
└───────────────────────────────┬──────────────────────────────────────────┘
                                │ HTTP + SSE
┌───────────────────────────────▼──────────────────────────────────────────┐
│ server.js — routing only (no tool calls)                                 │
│   lib/core.cjs      static · SSE hub · preview/206 · pull jobs · disk     │
│   lib/devices.cjs   registry, merge, capability resolution               │
│   lib/android.cjs   adb: resolve/install/spawn, logs, files, apps, shot   │
│   lib/ios.cjs       pymobiledevice3: venv, syslog, AFC, core-device, mir. │
└──────────────────────────────────────────────────────────────────────────┘
```

Why adapters and not a fork merge: the two 1.x servers share only ~88 identical lines and
different route names (`serial` vs `udid`, `/api/list` vs `/api/files/list`). Porting each
adapter behind one contract is cheaper and safer than reconciling two diverged route tables.

Why one process, one port: the toolchains do not conflict (`adb` and `usbmuxd` are separate
daemons). A single server owns both device lists, both log streams and one preview cache.

**Decision: one active log stream at a time.** Switching device or filters stops the current
stream and starts a new one, matching both 1.x apps. The ring buffer is cleared on switch so
Android lines can never appear under an iOS device.

---

## 3. Directory layout

```
unity-device-viewer/
├── package.json
├── CHANGELOG.md
├── README.md
├── .gitignore
├── index.html                  # entire renderer: markup + CSS + JS
├── server.js                   # route table only (~700 lines)
├── lib/
│   ├── core.cjs                # HTTP helpers, static, SSE hub, preview/range, pull jobs, disk
│   ├── devices.cjs             # registry, merge, capability resolution
│   ├── android.cjs             # adb adapter
│   ├── ios.cjs                 # pymobiledevice3 adapter
│   ├── ios-tool.cjs            # venv resolve/install/spawn (from ios lib/tool.cjs)
│   ├── ios-syslog.cjs          # syslog stream lifecycle (from ios lib/syslog.cjs)
│   ├── paths.cjs               # app-data root, cache/staging dirs, env overrides
│   └── errors.cjs              # code → status/message, tool stderr mapping
├── electron/
│   ├── main.cjs
│   └── preload.cjs
├── build/
│   ├── icon.icns
│   ├── icon.ico
│   └── icon.png
├── tests/
│   ├── run-all.cjs
│   ├── fixtures/
│   │   ├── fake-adb.cjs
│   │   ├── fake-ios-tool.cjs
│   │   └── mock-data.cjs       # canned API responses for UDV_MOCK=1
│   ├── test-core.cjs
│   ├── test-devices.cjs
│   ├── test-android.cjs
│   ├── test-ios.cjs
│   ├── test-logs.cjs
│   ├── test-files.cjs
│   ├── test-apps.cjs
│   ├── test-device.cjs
│   ├── test-mirror.cjs
│   ├── test-setup.cjs
│   └── test-ui.cjs
└── dist/                       # generated, never committed
```

`lib/ios-tool.cjs` and `lib/ios-syslog.cjs` are near-verbatim ports of the 1.1.0 modules
(851 and 261 lines). Keep their exported function names so the port is mechanical.

---

## 4. package.json

```json
{
  "name": "unity-device-viewer",
  "productName": "unity-device-viewer",
  "version": "2.0.0",
  "description": "Android and iOS/iPadOS log, file and device viewer for Unity developers",
  "main": "electron/main.cjs",
  "author": "Sanxdy",
  "license": "MIT",
  "private": true,
  "scripts": {
    "start": "node server.js",
    "desktop": "electron .",
    "check": "node --check server.js && node --check electron/main.cjs && node --check electron/preload.cjs && node --check lib/core.cjs && node --check lib/devices.cjs && node --check lib/android.cjs && node --check lib/ios.cjs && node --check lib/ios-tool.cjs && node --check lib/ios-syslog.cjs && node --check lib/paths.cjs && node --check lib/errors.cjs",
    "test": "npm run check && node tests/run-all.cjs",
    "build:mac": "electron-builder --mac --arm64",
    "build:win": "electron-builder --win --x64"
  },
  "devDependencies": {
    "electron": "44.3.0",
    "electron-builder": "26.15.3"
  },
  "build": {
    "appId": "com.sanxdy.unitydeviceviewer",
    "productName": "unity-device-viewer",
    "copyright": "Copyright © 2026 Sanxdy",
    "directories": { "output": "dist", "buildResources": "build" },
    "files": [
      "server.js",
      "lib/**/*",
      "index.html",
      "electron/**/*",
      "build/icon.png",
      "build/icon.icns",
      "build/icon.ico",
      "package.json"
    ],
    "mac": {
      "target": [{ "target": "dmg", "arch": ["arm64"] }],
      "category": "public.app-category.developer-tools",
      "icon": "build/icon.icns",
      "hardenedRuntime": false,
      "identity": null
    },
    "win": {
      "target": [{ "target": "nsis", "arch": ["x64"] }],
      "icon": "build/icon.ico"
    },
    "nsis": {
      "oneClick": false,
      "perMachine": false,
      "allowToChangeInstallationDirectory": true,
      "artifactName": "unity-device-viewer Setup ${version}.${ext}"
    },
    "dmg": { "artifactName": "unity-device-viewer-${version}-${arch}.${ext}" }
  }
}
```

Zero runtime dependencies. `electron` and `electron-builder` are dev-only; the packaged app
carries no `node_modules`. Both toolchains download on demand, so the installer stays ~122 MB.

---

## 5. Process model and lifecycle

Port **7800** (`PORT` env override). Same contract as both 1.x apps:

- `GET /api/health` → `{ ok: true, version, app: "unity-device-viewer" }`.
- Electron main probes health, compares `version` with `app.getVersion()`.
- Wrong/absent version → kill the port holder (`lsof -ti tcp:7800`; Windows `netstat -ano` + `taskkill`) → spawn `process.execPath` with `ELECTRON_RUN_AS_NODE=1`.
- Wait up to 4 s for the current version; last resort: any 200 on `/api/health`.
- `will-quit`: `POST /api/logs/clear`, kill the child, free the port, `app.exit(0)`.
- `app.requestSingleInstanceLock()`; second launch focuses the existing window.
- On boot the server kills any orphaned mirror child and clears the log ring.

**Coexistence warning:** the old Android app also uses 7800. Opening 2.0.0 while 1.5.0 is
running evicts 1.5.0's server (its window then loses its backend). Document it; do not try to
share the port.

The server falls back to `PORT+1..PORT+10` if `EADDRINUSE` persists (same as 1.x).

---

## 6. `lib/core.cjs`

Exports (all pure Node stdlib):

```js
module.exports = {
  sendJson, sendError, readBody,
  serveStatic,                 // GET /, /icon.png, /favicon.ico, /build/icon.png
  createSseHub,                // { addClient(req,res), broadcast(event,data), closeAll() }
  kindFromName, magicKind, hexHeader, isProbablyUtf8,
  createPreviewSession, createPullSession,
  buildPreviewPayload, handlePreviewFile, handleDownload,
  prunePreviewCache,
  createPullJob, getPullJob, serializePullJob, parseProgressChunk, checkDiskSpace,
  PULL_TIMEOUT_MS, CONTAINER_PULL_TIMEOUT_MS, PREVIEW_TIMEOUT_MS,
  TEXT_PREVIEW_MAX, IMAGE_PREVIEW_MAX, MEDIA_PREVIEW_MAX, BINARY_PREVIEW_MAX,
};
```

Rules:

- **Paths:** `lib/paths.cjs` owns every directory. `UDV_DATA_DIR` overrides the root (tests).
  - macOS `~/Library/Application Support/unity-device-viewer`
  - Windows `%LOCALAPPDATA%\unity-device-viewer`
  - Linux `$XDG_DATA_HOME/unity-device-viewer`
  - `preview/` cache dir name **`unity-device-preview-cache`**, max 15 entries, prune on write.
  - `pulled/` staging dir, one `pull-<id>/` subdir per pull.
- **Preview kinds:** union of both apps — `image`, `video`, `audio`, `pdf`, `doc`, `text`, `binary`, **`plist`** (binary plist converted with `plutil -convert xml1` on macOS; raw hex otherwise).
- **Preview limits:** text 64 KB, image 16 MB inline base64, media 256 MB (larger returns header + no URL), binary 64 KB.
- **206:** `handlePreviewFile` supports `Range: bytes=a-b`, returns `206` with `Content-Range`, `416` on invalid, `Accept-Ranges: bytes`; serves only from `preview/<prev-id>/<name>` with traversal checks.
- **Pull jobs:** `createPullJob` stores `{ pullId, deviceId, platform, state, percent, bytes, total, localPath, name, error, code, cancel }`. `serializePullJob` returns exactly:
  `{ ok, pullId, state, percent, bytes, total, localPath, name, error, code }` where `state` is `running | done | error | cancelled`.
- **Progress:** `parseProgressChunk` matches the last `NN%` in a chunk (works for `adb pull`'s `[ 42%]` and `afc pull`'s bar). Broadcast only on percent change.
- **Disk check:** `checkDiskSpace(dir)` uses `fs.statfsSync`; returns `{ ok, availableBytes }`; if `statfsSync` is absent (old Node/Windows), `{ ok: true, availableBytes: null }`.
- **SSE hub:** one `Set` of responses shared by logs, pull progress and setup. `retry: 2000`, `: ping` every 15 s, remove on `close`. `broadcast` never throws.
- **Static:** only `index.html`, `build/icon.png`, `favicon.ico`. No directory serving.

Constants:

```js
PULL_TIMEOUT_MS = 30 * 60 * 1000;          // all user pulls + pull-folder
CONTAINER_PULL_TIMEOUT_MS = 120 * 1000;    // iOS app-container single file
PREVIEW_TIMEOUT_MS = 120 * 1000;           // staging a preview
MAX_CACHE_ENTRIES = 15;
```

---

## 7. Devices and adapters

### 7.1 Device shape (one list, both platforms)

```json
{
  "id": "android:RF8M91XXXXX",
  "platform": "android",
  "name": "Pixel 7",
  "model": "panther",
  "osVersion": "14",
  "connection": "usb",
  "state": "device",
  "capabilities": ["logs", "files", "apps", "screenshot", "adb.restart"],
  "meta": { "serial": "RF8M91XXXXX", "transport": "usb" }
}
```

```json
{
  "id": "ios:00008020-001268AE1141402E",
  "platform": "ios",
  "name": "iPad 8th Gen",
  "model": "iPad11,6",
  "osVersion": "26.7.3",
  "connection": "wifi",
  "state": "paired",
  "capabilities": ["logs", "files", "files.media", "apps", "screenshot", "device.ddi", "mirror"],
  "meta": { "udid": "00008020-001268AE1141402E", "devMode": true, "ddi": true, "tunnel": "userspace" }
}
```

`id` is `platform + ':' + native id`. All cross-platform routes take `deviceId`; the registry
splits it and calls the adapter. Native ids never appear in cross-platform bodies.

### 7.2 Capability matrix

| Capability | Android | iOS | Notes |
| --- | --- | --- | --- |
| `logs` | ✓ | ✓ | one active stream |
| `files` | ✓ | ✓ | list/stat/preview/pull/push/delete |
| `files.sdcard` | ✓ | — | root `/sdcard` |
| `files.appPrivate` | ✓ | ✓ | Android `/data/data/<pkg>` needs `run-as` or root; iOS dev-signed only |
| `files.media` | — | ✓ | AFC `/var/mobile/Media` |
| `files.container` | — | ✓ | core-device domain + bundle id |
| `files.pullFolder` | ✓ | ✓ | `adb pull <dir>` / `afc pull -r` |
| `apps` | ✓ | ✓ | list |
| `apps.install` | ✓ `.apk` | ✓ signed `.ipa`/`.app` | signing error mapped |
| `apps.uninstall` | ✓ | ✓ | |
| `screenshot` | ✓ | ✓ | Android `exec-out screencap -p` (binary-safe) |
| `screenshot.rotate` | — | ✓ | client-side canvas only |
| `crashlogs` | — | ✓ | `systemCrashLogs` domain |
| `device.reboot` | ✓ | ✓ | `adb reboot` / `diagnostics restart` |
| `device.pair` | — | ✓ | Trust prompt |
| `device.devmode` | — | ✓ | reveal + status |
| `device.ddi` | — | ✓ | auto-mount |
| `device.wifi` | — | ✓ | `lockdown wifi-connections` |
| `adb.restart` / `adb.kill` | ✓ | — | |
| `connect.tcp` | ✓ | — | `adb connect host:5555` |
| `mirror` | — | ✓ iPadOS 27+ | capability probe decides at runtime |

`capabilities` is computed per device, not per platform: an iOS device without Developer Mode
loses `device.ddi`, `apps.install`, `crashlogs`, `screenshot`; an Android device in
`unauthorized` state keeps only `connect.tcp`/`adb.*`.

### 7.3 Adapter interface

Both adapters export the same object. Any method may return
`{ ok: false, code, error, status?, hint?, output? }`; the route layer passes it through.

```js
{
  platform: 'android' | 'ios',

  // lifecycle
  async init(),                       // resolve/install tool, no device needed
  async setupStatus(),                // { ready, stage, source, version, error, extras }
  startInstall(),                     // { started, alreadyRunning }
  addSetupClient(req, res),           // SSE: stage | log | done | error

  // devices
  async listDevices(),                // Device[]
  async deviceInfo(deviceId),         // unified info object (§8.7)

  // logs
  async startLogs(deviceId, filters), // { ok, running, filters }
  async stopLogs(),
  clearLogs(),
  addLogClient(req, res),             // SSE init/backlog/line/status/cleared
  logState(),

  // files
  async listDir(deviceId, target, path),
  async statPath(deviceId, target, path),
  async previewPath(deviceId, target, path),
  async pullPath(deviceId, target, path, { localPath, onProgress, signal }),
  async pullFolder(deviceId, target, path, { localDir, recursive, onProgress, signal }),
  async pushFiles(deviceId, target, dir, localPaths, { overwrite }),
  async deletePath(deviceId, target, path),

  // apps
  async listApps(deviceId),
  async installApp(deviceId, localPath),
  async launchApp(deviceId, appId),
  async terminateApp(deviceId, appId),
  async uninstallApp(deviceId, appId),

  // device actions
  async screenshot(deviceId, localPath),
  async reboot(deviceId),
  async action(deviceId, action, args), // platform-only verbs, capability-checked
}
```

`target` is a discriminated object:

```json
{ "kind": "sdcard" }
{ "kind": "appPrivate", "package": "com.DefaultCompany.Game" }
{ "kind": "media" }
{ "kind": "container", "bundleId": "com.DefaultCompany.Game", "domain": "appDataContainer" }
```

`path` is always a **relative path without a leading slash** for iOS and an **absolute path**
for Android. The adapter owns normalization; the UI never mixes them.

### 7.4 Android adapter (`lib/android.cjs`)

Port of the 1.5.0 server internals into functions:

- **Resolve:** `ADB_BIN` (absolute) → `ADB_PATH` → managed dir
  (`ADB_INSTALL_DIR` → appdata `platform-tools`) → `PATH` → `ANDROID_SDK_ROOT`/`ANDROID_HOME`
  → `/opt/homebrew/bin/adb`, `/usr/local/bin/adb`.
- **Install:** Google `platform-tools-latest-{darwin,windows,linux}.zip`, extract into
  `<appdata>/platform-tools`, chmod `adb`, verify by running `adb version`. One install at a
  time; progress streamed to `/api/setup/stream?platform=android`.
- **List:** `adb devices -l` → `{ serial, state, model, product, transport }`.
- **Logs:** `adb -s <serial> logcat` with `-s <tags>` when a tag filter is active. `All`
  sends no `-s`. Empty tag set = all. Lines are raw text; parse level/tag best-effort for
  filtering, keep `t` raw.
- **Files:** `shell ls -1Ap <path>`, `stat -c '%s %Y'`, `dd ... | base64` for prefix,
  `pull`, `push` (size-verified), `rm -f -- <path>` (new in 2.0.0).
- **Pull progress:** `adb pull` prints `[ 42%]`; feed it to `onProgress`.
- **Apps (new in 2.0.0):** `pm list packages -3` → `{ appId }`; launch
  `monkey -p <pkg> -c android.intent.category.LAUNCHER 1`; terminate `am force-stop <pkg>`;
  install `adb install -r`; uninstall `adb uninstall`.
- **Screenshot (new):** `adb -s <serial> exec-out screencap -p` collected as a **Buffer**
  (never string-concatenated; CRLF corruption on Windows).
- **Actions:** `restart` = `kill-server` + `start-server`; `kill` = `kill-server`;
  `connect`/`disconnect`; `reboot`.
- **Errors:** `unauthorized` → `ADB_UNAUTHORIZED` 409, `offline` → `DEVICE_OFFLINE` 409,
  `no devices` → `NO_DEVICE` 409, missing binary → `TOOL_MISSING` 503.

### 7.5 iOS adapter (`lib/ios.cjs`)

Wraps `lib/ios-tool.cjs` + `lib/ios-syslog.cjs`; the 1.1.0 route bodies become methods:

- **Resolve/install:** `PYMOBILEDEVICE3_BIN` / `IOS_TOOL_BIN` → appdata `pymd-venv` →
  `uv` (`uv venv --python 3.12`, `uv pip install pymobiledevice3==11.67.2`) or
  `python3 -m venv` + `pip`. Windows checks Apple Mobile Device Support first.
- **List:** `usbmux list`, normalized to the Device shape (`ConnectionType` → `usb|wifi`).
- **Logs:** `syslog live --format json` with `-pn`, `-s`, `-c`, `-mi`, `-v`, `--no-debug`.
  Normalize each JSON line: `process` from `filename`, `subsystem`/`category` from `label`.
- **Files:** AFC shell for media (`ls`, `stat` via parent listing), core-device
  `list-directory`/`stat`/`read-file`/`write-file`/`remove` for containers.
- **Pull:** `afc pull` or `read-file -o`; `PULL_TIMEOUT_MS` for media,
  `CONTAINER_PULL_TIMEOUT_MS` for containers; progress from `afc pull`.
- **Apps:** `apps list --type Any [--calculate-sizes]`, `apps install`,
  `core-device launch-application` (fallback `dvt launch`),
  `core-device send-signal-to-process`, `apps uninstall`.
- **Screenshot:** `core-device screen-capture screenshot` (fallback `dvt screenshot`).
- **Mirror:** `display get-media-support-info` + `lockdown info` version;
  `serve-web --http-port 8100-8199 --bind 127.0.0.1 --password <random>`; wait ≤15 s for the
  listener; one session per device; kill on stop, disconnect and server exit.
- **Errors:** port 1.1.0 `mapToolError` unchanged — `DEVICE_LOCKED`, `NOT_PAIRED`,
  `DEVMODE_OFF`, `DDI_MISSING`, `TUNNEL_REQUIRED`, `SIGNING_REJECTED`,
  `CONTAINER_ACCESS_DENIED`, `PERMISSION_DENIED`, `TIMEOUT`.

### 7.6 One list, two sources

`lib/devices.cjs`:

```js
async function listDevices() {
  const [android, ios] = await Promise.allSettled([
    android.listDevices(), ios.listDevices(),
  ]);
  const devices = [];
  const warnings = [];
  // fulfilled → concat; rejected → warning { platform, code, message }
  return { ok: true, devices, warnings };
}
```

- One platform failing (tool missing, no driver) never fails the request.
- Results are sorted: connected first, then platform (`android` before `ios`), then name.
- Capabilities are recomputed on every list (cheap; cached 5 s per device).
- `GET /api/devices` returns `warnings` so the UI can show "iOS toolchain not installed" without blocking Android.

---

## 8. HTTP + SSE API

Conventions:

- JSON in/out, `Content-Type: application/json; charset=utf-8`.
- Success: `{ "ok": true, ... }`. Failure: `{ "ok": false, "code": "...", "error": "...", "hint"?: "...", "output"?: "..." }`.
- Body cap 1 MB, except `/api/logs/save` (110 MB).
- All ids validated with `/^[A-Za-z0-9._:-]+$/`; paths length ≤ 1024.
- Unknown route → `404 NOT_FOUND`.

### 8.1 Health and setup

| Method | Route | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/health` | — | `{ ok, version, app }` |
| GET | `/api/setup/status` | — | `{ ok, android: {...}, ios: {...} }` |
| POST | `/api/setup/install` | `{ platform }` | `{ ok, started, alreadyRunning }` |
| GET | `/api/setup/stream?platform=` | — | SSE `stage`, `log`, `done`, `error` |
| GET | `/api/setup/probe` | — | `{ ok, missing: [] }` |

`setupStatus()` per platform:

```json
{
  "ready": false,
  "stage": "needs-install",
  "source": "managed|path|sdk|venv|env",
  "version": "11.67.2",
  "path": "/…/pymobiledevice3",
  "error": null,
  "extras": { "python": "3.9.6", "uv": null, "driverOk": true }
}
```

`stage` values: `ready | needs-install | needs-prereq | needs-driver | installing | error`.

### 8.2 Devices

| Method | Route | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/devices` | — | `{ ok, devices: Device[], warnings: [] }` |
| POST | `/api/devices/refresh` | `{ platform? }` | same as above |
| GET | `/api/devices/:id` | — | `{ ok, device }` |

### 8.3 Logs

| Method | Route | Body | Response |
| --- | --- | --- | --- |
| POST | `/api/logs/start` | `{ deviceId, filters }` | `{ ok, running, filters }` |
| POST | `/api/logs/stop` | — | `{ ok, running: false }` |
| POST | `/api/logs/clear` | — | `{ ok }` |
| GET | `/api/logs/stream` | — | SSE |
| POST | `/api/logs/save-dialog` | `{ filename }` | `{ ok, path }` |
| POST | `/api/logs/save` | `{ path, content }` | `{ ok, path, bytes }` |

`filters`:

```json
{
  "preset": "unity",
  "tags": ["Unity", "UnityFramework"],
  "process": "Unity",
  "subsystems": [],
  "categories": [],
  "matches": ["NullReference"],
  "noDebug": false
}
```

Mapping: Android uses `tags` (`All`/empty → no `-s`), ignores the rest server-side and
filters client-side. iOS maps `process`→`-pn`, `subsystems`→`-s`, `categories`→`-c`,
`matches`→`-mi`, `noDebug`→`--no-debug`. Starting with different filters always stops the
old stream first (no spurious `stopped` event during the restart — the 1.0.5 fix).

SSE events:

| Event | Payload |
| --- | --- |
| `init` | `{ running, filters, lineCount, startedAt, platform }` |
| `backlog` | `[line, …]` |
| `line` | `{ t, ts?, level?, process?, tag?, message? }` |
| `status` | `{ state: "started"\|"stopped"\|"error", code?, message?, tags? }` |
| `stderr` | `{ t }` (Android only) |
| `cleared` | `{}` |
| `pull-progress` | `{ pullId, percent, bytes, total }` |

### 8.4 Apps

| Method | Route | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/apps?deviceId=` | — | `{ ok, apps: App[] }` |
| POST | `/api/apps/launch` | `{ deviceId, appId }` | `{ ok, pid? }` |
| POST | `/api/apps/terminate` | `{ deviceId, appId }` | `{ ok, pid?, note? }` |
| POST | `/api/apps/install` | `{ deviceId, localPath }` | `{ ok, appId }` |
| POST | `/api/apps/uninstall` | `{ deviceId, appId }` | `{ ok }` |

`App`: `{ appId, name, version?, system, size? }` — `appId` is the Android package or the
iOS bundle id. Install is path-based (native dialog), never a byte upload.

### 8.5 Files

| Method | Route | Body | Response |
| --- | --- | --- | --- |
| POST | `/api/files/list` | `{ deviceId, target, path }` | `{ ok, path, entries: Entry[] }` |
| POST | `/api/files/stat` | `{ deviceId, target, path }` | `{ ok, size, mtime, isDir }` |
| POST | `/api/files/preview` | `{ deviceId, target, path }` | preview payload |
| GET | `/api/preview-file` | `?previewId=&name=` | bytes / 206 |
| POST | `/api/files/pull` | `{ deviceId, target, path }` | `{ ok, pullId, name, localPath, state: "running" }` |
| GET | `/api/files/pull/:pullId` | — | `{ ok, state, percent, bytes, total, localPath, name, error, code }` |
| POST | `/api/files/pull/:pullId/cancel` | — | `{ ok, pullId, state: "cancelled" }` |
| POST | `/api/files/pull-folder` | `{ deviceId, target, path, localDir, recursive }` | `{ ok, pullId }` |
| POST | `/api/files/push` | `{ deviceId, target, path, localPaths[], overwrite }` | `{ ok, results: PushResult[] }` |
| POST | `/api/files/delete` | `{ deviceId, target, path }` | `{ ok }` |
| GET | `/api/download?pullId=&name=` | — | attachment |

`Entry`: `{ name, isDir, size, mtime }` (mtime as ISO string or epoch ms — pick epoch ms,
the UI formats it).

`PushResult`: `{ localPath, name, status: "pushed"|"skipped"|"failed", bytes, error? }`.
Push is size-verified on the device; mismatch → `failed` with `SIZE_MISMATCH`.

Pull timeouts: `PULL_TIMEOUT_MS` for every pull and pull-folder. Cancel is idempotent-safe:
a second cancel returns `409 PULL_CANCELLED`.

Preview payload (identical shape for both platforms):

```json
{
  "ok": true,
  "kind": "image|video|audio|pdf|doc|text|binary|plist",
  "mime": "image/png",
  "encoding": "base64|url|utf8",
  "content": "…",
  "url": "/api/preview-file?previewId=prev-…&name=…",
  "bytesRead": 1234,
  "totalSize": 1234,
  "truncated": false
}
```

### 8.6 Device (cross-platform)

| Method | Route | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/device/info?deviceId=` | — | `{ ok, info }` |
| GET | `/api/device/capabilities?deviceId=` | — | `{ ok, capabilities, reasons }` |
| POST | `/api/device/screenshot` | `{ deviceId }` | `{ ok, previewId, name, url }` |
| POST | `/api/device/screenshot/save` | `{ previewId, path? }` | `{ ok, path }` |
| POST | `/api/device/reboot` | `{ deviceId }` | `{ ok }` |

`info`:

```json
{
  "id": "ios:…", "platform": "ios",
  "name": "iPad 8th Gen", "model": "iPad11,6", "osVersion": "26.7.3",
  "build": "23H131", "connection": "usb", "state": "paired",
  "battery": { "capacity": 87, "charging": true, "externalConnected": true },
  "storage": { "total": 64000000000, "available": 21000000000 },
  "capabilities": ["logs", "files", "…"],
  "android": null,
  "ios": { "udid": "…", "devMode": true, "ddi": true, "paired": true, "tunnel": "userspace" }
}
```

Android fills `android: { serial, product, device, transport }` and leaves `ios: null`;
iOS the reverse.

### 8.7 Android-only

| Method | Route | Body | Response |
| --- | --- | --- | --- |
| POST | `/api/adb/restart` | — | `{ ok, output }` |
| POST | `/api/adb/kill` | — | `{ ok, output }` |
| POST | `/api/adb/connect` | `{ host }` | `{ ok, host, output }` |
| POST | `/api/adb/disconnect` | `{ host? }` | `{ ok, output }` |

Both restart and kill stop the active logcat stream first and wait for the child to exit
(the 1.5.0 behaviour). `host` is validated `/^[A-Za-z0-9._:-]+$/`; a missing port becomes `:5555`.

### 8.8 iOS-only

| Method | Route | Body | Response |
| --- | --- | --- | --- |
| POST | `/api/ios/pair` | `{ deviceId }` | `{ ok }` |
| POST | `/api/ios/wifi` | `{ deviceId, state: "on"\|"off" }` | `{ ok, state }` |
| POST | `/api/ios/devmode/reveal` | `{ deviceId }` | `{ ok }` |
| POST | `/api/ios/ddi/mount` | `{ deviceId }` | `{ ok, mountedAt }` |
| GET | `/api/ios/crash-logs?deviceId=` | — | `{ ok, entries }` |
| POST | `/api/ios/crash-logs/pull` | `{ deviceId, name }` | `{ ok, pullId, name, localPath }` |
| GET | `/api/ios/mirror/capability?deviceId=` | — | `{ ok, supported, iosVersion, reason }` |
| POST | `/api/ios/mirror/start` | `{ deviceId }` | `{ ok, url, port }` |
| POST | `/api/ios/mirror/stop` | `{ deviceId }` | `{ ok }` |
| GET | `/api/ios/mirror/status?deviceId=` | — | `{ ok, running, url, port }` |

Mirror errors: `409 MIRROR_UNSUPPORTED`, `504 MIRROR_START_TIMEOUT`, `500 MIRROR_EXITED`,
`503 PORT_UNAVAILABLE`.

### 8.9 Error codes

| Code | HTTP | Meaning |
| --- | --- | --- |
| `INVALID_INPUT` | 400 | bad/missing field |
| `PATH_DENIED` | 400/403 | traversal, non-absolute local path, invalid name |
| `NO_DEVICE` | 409 | device gone |
| `DEVICE_OFFLINE` | 409 | adb state offline |
| `ADB_UNAUTHORIZED` | 409 | accept the RSA prompt on the phone |
| `DEVICE_LOCKED` | 409 | unlock the device |
| `NOT_PAIRED` | 409 | trust this computer |
| `DEVMODE_OFF` | 409 | enable Developer Mode |
| `DDI_MISSING` | 409 | mount the developer image |
| `TUNNEL_REQUIRED` | 409 | iOS 17+ tunnel unavailable |
| `CONTAINER_ACCESS_DENIED` | 403 | switch to Device Media |
| `SIGNING_REJECTED` | 400 | IPA/APK signature rejected |
| `TOOL_MISSING` | 503 | toolchain not installed |
| `TOOL_ERROR` | 500 | unclassified tool failure |
| `TIMEOUT` | 504 | tool command timed out |
| `PULL_CANCELLED` | 409 | cancel repeated / already cancelled |
| `PULL_DISK_FULL` | 507 | destination too small |
| `MIRROR_UNSUPPORTED` | 409 | iPadOS < 27 or no media feature |
| `MIRROR_START_TIMEOUT` | 504 | serve-web did not listen in 15 s |
| `NOT_FOUND` | 404 | unknown route/id |
| `INTERNAL_ERROR` | 500 | unexpected |

---

## 9. UI contract (`index.html`)

Single file, no framework, no build step. Same 4 glass themes, same grid-lock layout.

### 9.1 Tabs and layout

Top bar: app name, device picker, theme selector, window controls.

Tabs: **Logs · Apps · Files · Device**. Tab state in `udv.tab`.

Grid per tab (same as iOS 1.1.0):

```css
.workspace[data-tab="logs"]   { grid-template-columns: 250px minmax(0,1fr); }
.workspace[data-tab="apps"]   { grid-template-columns: minmax(0,1fr); }
.workspace[data-tab="files"]  { grid-template-columns: 232px minmax(0,1fr) 400px; }
.workspace[data-tab="device"] { grid-template-columns: minmax(0,1fr); }
```

Every `.pane` **must** carry `data-pane="logs|apps|files|device"` (the 1.0.4 bug). Switching
tabs hides all panes and shows the matching one; the tab bar is disabled until a device is
selected.

### 9.2 Device picker

- One `<select>` (or button list) fed by `GET /api/devices`.
- Each option: `[Android] Pixel 7 · 14 · USB` / `[iOS] iPad 8th Gen · 26.7.3 · Wi-Fi`.
- Platform badge colours: Android green (`--accent`), iOS blue (`--info`).
- Group headers: **Android** and **iOS**; disabled group with "Install toolchain" when that
  platform has no devices and its setup is not ready.
- Selection stored as `udv.lastDeviceId`; on boot, restore if still present, else pick the
  first connected device.
- A warning row under the picker renders `warnings[]` from `/api/devices`.

### 9.3 Device tab — capability-driven actions

The tab is a set of cards. Each action button declares:

```js
{ id: 'adb.restart', label: 'Restart ADB', icon: '🔁', capability: 'adb.restart',
  danger: false, confirm: null, run: () => post('/api/adb/restart') }
```

Render only when `device.capabilities.includes(capability)`. Never `if (platform === …)` in
the render path — the capability list is the single source of truth.

Cards:

1. **Identity** — name, model, OS, build, connection, UDID/serial (copy), platform badge.
2. **Battery / Storage** — same bars as 1.1.0; hidden when the platform returns `null`.
3. **Screenshot** — Capture, Switch orientation (iOS only, cycles 0/90/180/270), Save as…,
   Reveal. Save note: "saves the original, unrotated bytes".
4. **Maintenance** — Android: Restart ADB, Kill ADB, Connect (host input), Disconnect.
   iOS: Pair/Trust, Reveal Developer Mode, Mount DDI, Toggle Wi-Fi, Reboot.
5. **Crash logs** (iOS only) — list `.ips`, Pull.
6. **Live mirror** (iOS only) — see §9.6.

Destructive actions (`Reboot`, `Kill ADB`, `Delete`, `Uninstall`) use a two-step inline
confirm (`data-confirm="1"` then a second click within 5 s) — no blocking `confirm()`.

### 9.4 Files tab

Left rail — **location selector**:

- Android: `Internal storage (/sdcard)`, `App private (run-as)` + package picker.
- iOS: `Device Media`, `App Container` + bundle picker + domain select
  (`appDataContainer`, `appGroupDataContainer`, `temporary`).

Middle — path breadcrumb + entries table (`Name`, `Size`, `Modified`). Double-click a folder
to enter; single-click a file to preview.

Right — preview pane with `Pull to computer`, `Pull all in this folder`, `Push…`, `Delete`,
`Save pulled file as…`, and the pull progress bar with `Cancel`.

Toolbar chips:

- **🎥 Screen recordings** (iOS only, capability `files.media`): client-side filter on
  `/^RPReplay_Final/i` plus `.mov|.mp4`; empty state names how many items are hidden.
- **📷 DCIM** (iOS only): switch to Device Media and list `DCIM`.
- **⬆ Up**, **🔄 Refresh**.

Rules:

- The pull button is enabled only when a file is selected and `capabilities.includes('files')`.
- Progress: indeterminate until the first `pull-progress`, then determinate with
  `aria-valuenow`; Cancel calls the cancel route and restores the button.
- `Pull all` opens the native folder picker (`show-folder-dialog`) and posts
  `{ localDir, recursive: true }`.
- Android paths are absolute (`/sdcard/Download`); iOS paths are relative (`DCIM/101APPLE`).
  The UI keeps one `state.path` per location and resets it when the location changes.
- Delete asks for confirmation and refreshes the listing.

### 9.5 Logs tab

Left rail: platform-aware presets + filters.

- Android presets: `Unity`, `UnityFramework`, `CRASH`, `All`; free-text **Tags** input
  (comma-separated); `Hide debug`; `Clear`; `Save log`.
- iOS presets: `All`, `Unity`, `Unity (message match)`, `Errors`; fields **Process**,
  **Subsystem**, **Category**, **Message match**; `Hide debug`; `Clear`; `Save log`.

Preset model: `{ id, label, filters }`; stored in `udv.presets`. Clicking a preset restarts
the stream **and** immediately re-filters the displayed buffer (`lineMatchesFilters()`), the
1.0.5 fix. `All` sends no server filter.

Stream pane: monospace, wrap toggle, level colours, auto-scroll with "jump to bottom",
line count, connection state (`idle|running|stopped|error`). Max 20 000 lines in the ring.

### 9.6 Live mirror (iOS only)

Card in the Device tab, capability `mirror`:

- On device select, `GET /api/ios/mirror/capability`.
- Supported: **Start mirroring** → `POST /api/ios/mirror/start` → iframe
  `http://127.0.0.1:<port>/?password=…`, **Open in browser**, **Stop mirroring**.
- HEVC guard: `VideoDecoder.isConfigSupported({ codec: 'hvc1.1.6.L93.B0' })`; if unsupported,
  keep a persistent warning pointing at "Open in browser" and the OS workaround.
- Unsupported: plain reason ("Live mirroring needs iPadOS 27+. This iPad runs 26.7.3.") plus
  the OS tip (macOS QuickTime → File → New Movie Recording; Windows AirPlay receiver).
- **No 1 fps polling, no "Live view (beta)"** anywhere. A UI test asserts this.
- Stop the mirror session on `beforeunload`.

### 9.7 Themes and settings migration

Themes: `dark-glass`, `smoked-glass`, `aurora-glass`, `paper-glass`; OS default on first run;
`udv.theme`.

Canonical keys: `udv.theme`, `udv.tab`, `udv.presets`, `udv.androidTags`, `udv.androidHost`,
`udv.lastDeviceId`, `udv.shotRotation`, `udv.showSystemApps`, `udv.migrated`.

One-time migration in the renderer:

```js
const LEGACY = {
  'ulc-theme': 'udv.theme',
  'iosdv.theme': 'udv.theme',
  'ulc-tag-presets': 'udv.presets',
  'iosdv.presets': 'udv.presets',
  'ulc-tags': 'udv.androidTags',
  'ulc-host': 'udv.androidHost',
  'iosdv.udid': 'udv.lastIosUdid',
  'iosdv.shotRotation': 'udv.shotRotation',
  'iosdv.tab': 'udv.tab',
};
```

Run once when `udv.migrated !== '1'`; copy the first non-null value; never overwrite an
existing `udv.*`; then set `udv.migrated = '1'`.

**Honest limitation:** `localStorage` is per-origin and per-Electron-userData. The new app
runs on 7800 under `unity-device-viewer`, so:
- `ulc-*` is only readable if the old Android app's storage is in the same userData — it is
  not, so in practice the theme/presets reset once.
- `iosdv.*` lived on 7801 and can never be read from 7800.

Therefore: migration is best-effort by design; device selection, presets and theme are
re-seeded. Document this in the release notes. Do **not** copy another app's LevelDB.

### 9.8 Empty, loading and error states

Every tab has: no-device state ("Connect an Android device or install the iOS toolchain"),
loading skeleton, and an error banner that renders `code` + `error` + optional `hint`
(e.g. `ADB_UNAUTHORIZED` → "Accept the USB debugging prompt on the phone").

---

## 10. Electron shell

### 10.1 `electron/main.cjs`

Port 7800; single instance; health/version eviction; spawn with `ELECTRON_RUN_AS_NODE=1`;
window 1320×860, min 1024×700, `titleBarStyle: 'hiddenInset'` on macOS; background `#0a1018`.

IPC (all `ipcMain.handle` unless noted):

| Channel | Payload | Returns |
| --- | --- | --- |
| `window-minimize` / `window-maximize` / `window-close` (on) | — | — |
| `app-version` | — | string |
| `show-save-dialog` | dialog options | `{ canceled, filePath?, error? }` |
| `show-open-dialog` | dialog options | `{ canceled, filePaths[] }` |
| `show-folder-dialog` | `{ title? }` | `{ canceled, folderPath }` |
| `copy-staged-file` / `save-staged-file` | `{ sourcePath, destinationPath }` or two strings | `{ ok, path, size }` |
| `open-external` | url | `{ ok }` (http/https only) |
| `reveal-in-folder` | path | `{ ok }` |

Quit cleanup: clear logs, kill server child, kill port holders, `app.exit(0)`; 2.5 s cap.

### 10.2 `electron/preload.cjs`

Exposes exactly `window.desktopApp`:

```js
{
  platform, isElectron,
  minimize, maximize, close,
  appVersion,
  showSaveDialog, showOpenDialog, showFolderDialog,
  copyStagedFile, saveStagedFile,
  openExternal, revealInFolder,
}
```

No `ipcRenderer`, no `fs`, no `child_process` in the renderer. `contextIsolation: true`,
`nodeIntegration: false`, `sandbox: false` (preload needs `require('electron')`).

---

## 11. Test plan and hooks

### 11.1 Hooks

| Env | Purpose |
| --- | --- |
| `ADB_BIN` | absolute path to a fake `adb` (new; highest priority over `ADB_PATH`) |
| `ADB_INSTALL_DIR` | isolated managed platform-tools dir |
| `IOS_TOOL_BIN` | fake `pymobiledevice3` |
| `IOS_TOOL_ROOT` | isolated venv/appdata root |
| `UDV_DATA_DIR` | unified appdata root (preview/pulled/venv/platform-tools) |
| `UDV_TEST_PORT` | port for test servers (default 7800, tests use 7810+) |
| `UDV_MOCK=1` | `server.js` serves `tests/fixtures/mock-data.cjs` responses without tools |
| `IOS_TOOL_SCENARIO` / `IOS_FAKE_SCENARIO` | fake iOS scenario name |
| `ADB_SCENARIO` | fake ADB scenario name |

`UDV_MOCK=1` is the parallelisation seam: Backend lands it in its first commit so Frontend
can run the real server and real routes before the adapters are finished.

### 11.2 Fake ADB scenarios (`tests/fixtures/fake-adb.cjs`)

`happy`, `empty`, `unauthorized`, `offline`, `missing`, `logcat_exit`, `pull_slow`,
`pull_fail`, `push_mismatch`, `restart_fail`, `screenshot_ok`.

Fake prints realistic output: `List of devices attached`, `[ 42%]`, `stat -c`, base64
prefixes, `pm list packages`, `exec-out screencap -p` (PNG bytes).

### 11.3 Fake iOS

Keep the 1.1.0 `fake-ios-tool.cjs` and scenarios unchanged (`happy`, `empty`, `unpaired`,
`locked`, `devmode_off`, `ddi_missing`, `tunnel_required`, `signing_rejected`,
`size_mismatch`, `slow_pull`, `ios27`, `mirror_timeout`, `tool_contract_mismatch`).

### 11.4 Suites

| Suite | Covers |
| --- | --- |
| `test-core` | static, health, SSE hub, 206/416, preview kinds incl. plist, pull job lifecycle, cancel, disk check |
| `test-devices` | merge, one-platform failure, sort, capabilities, warnings |
| `test-android` | resolve order, devices, list/stat/preview, pull progress, push verify, delete, apps, screenshot buffer, restart/kill |
| `test-ios` | venv resolve/install stages, devices, AFC + container files, pull timeouts, apps, screenshot fallback, crash logs |
| `test-logs` | Android tags, iOS filters, restart clears spurious `stopped`, buffer filtering, save |
| `test-files` | both targets, path rules, traversal rejection, pull-folder, push results, delete |
| `test-apps` | list/launch/terminate/install/uninstall both platforms, signing error |
| `test-device` | info shape, capabilities gating, reboot, screenshot save |
| `test-mirror` | 26 → 409, ios27 → start/status/stop, timeout, port exhaustion |
| `test-setup` | status stages, install streaming, Windows driver branch (mocked) |
| `test-ui` | 4 themes, every pane has `data-pane`, tab switching, capability-gated buttons, **no 1fps control**, migration function, screen-recordings chip, DCIM button |

`tests/run-all.cjs` runs each suite as a child process with the env above, one temp
`UDV_DATA_DIR` per suite, and exits non-zero on any failure. Target: ≥ 11 suites, all green.

---

## 12. Work split and file ownership

Freeze this document as the contract. Any JSON-shape change needs tech-lead sign-off.

### Backend (all server logic)

Owns: `server.js`, `lib/core.cjs`, `lib/devices.cjs`, `lib/android.cjs`, `lib/ios.cjs`,
`lib/ios-tool.cjs`, `lib/ios-syslog.cjs`, `lib/paths.cjs`, `lib/errors.cjs`,
`tests/fixtures/fake-adb.cjs`, `tests/fixtures/fake-ios-tool.cjs`, `tests/fixtures/mock-data.cjs`.

Order:
1. `paths` + `errors` + `core` + `UDV_MOCK=1` + `server.js` skeleton with every route returning mock data. **Commit this first** so Frontend is unblocked.
2. `devices` + `android` (port 1.5.0 + new apps/screenshot/delete/pull progress).
3. `ios` (port 1.1.0 modules + mirror).
4. `fake-adb` + fill mock data; run `npm run check`.

### Frontend (renderer + shell)

Owns: `index.html`, `electron/main.cjs`, `electron/preload.cjs`, `build/icon.*`.

Order:
1. Shell + port eviction + IPC + preload.
2. Layout, 4 themes, tab switching with `data-pane`.
3. Device picker with platform badges; capability-driven Device tab.
4. Files tab (both targets, progress, chips).
5. Logs tab (platform-aware presets), Apps tab, mirror card.
6. Migration + empty/error states; run against `UDV_MOCK=1`.

Frontend never edits `lib/*`, `server.js` or fixtures. If a shape is missing, request it;
do not invent a parallel shape.

### QA

Owns: `tests/run-all.cjs`, `tests/test-*.cjs`.

- Build suites against the frozen contract, not the implementation.
- Run both fake toolchains; assert exact codes/statuses.
- Regression list from 1.x: `data-pane` presence, filter restart without `stopped`, pull
  cancel 409, mirror unsupported 409, screenshot rotation is client-only, no 1fps control.

### DevOps

Owns: `package.json` (already specified), `CHANGELOG.md`, `README.md`, `.gitignore`, `dist/`.

- `2.0.0` entry; clean `dist/`; arm64 DMG + x64 NSIS; mount DMG and verify
  `Mach-O 64-bit executable arm64` + bundle version `2.0.0`; verify `dist/` holds only 2.0.0.

---

## 13. Risks, migration, rollback

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Android regressions from porting 1.5.0 | released app behaviour changes | port function-by-function, keep fake-ADB scenarios for every 1.x test |
| New Android apps/screenshot/delete code | untested paths | mark new in CHANGELOG; QA covers with fake ADB; live device check before release |
| Two toolchains in one process | setup races, port conflicts | installs are per-platform and serialised; mirror uses 8100–8199 |
| Port 7800 shared with 1.5.0 | opening 2.0.0 evicts the old server | documented; 2.0.0 is the replacement |
| `iosdv.*` settings cannot migrate | one-time theme/preset reset | documented; `udv.*` defaults are sane |
| Windows HEVC in the mirror iframe | black panel | `VideoDecoder.isConfigSupported` guard + "Open in browser" |
| `afc pull -r` layout unverified | duplicate/merged folder | QA pins it with the fake; if ambiguous, pull entries individually |
| Old app data left behind | disk clutter | README says the 1.x apps can be uninstalled after 2.0.0 parity |

Rollback: 2.0.0 is a new appId with its own userData; uninstalling it leaves 1.x untouched.
No migration writes into the old repos or their app-data roots.

---

## 14. Open items

1. Android `run-as` app-private browsing only works for debuggable apps — capability probe
   must verify `run-as <pkg> ls` before showing the location.
2. `adb pull <dir>` progress format on Windows needs a fake-ADB assertion.
3. Android screenshot via `exec-out` must be buffer-collected; verify on Windows (CRLF).
4. iPadOS 27 `serve-web` and `afc pull -r` layout remain unverified on real hardware.
5. Exact screen-recording filename on iPadOS 26 (`RPReplay_Final*.MOV`) still unconfirmed —
   the chip matches the documented pattern and falls back to `.mov/.mp4`.
