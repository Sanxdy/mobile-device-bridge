# Mobile Device Bridge

**Android logcat, iOS syslog, a live mirror of the phone screen, and the device's files in one desktop window.**

<p align="center">
  <img src="docs/images/hero-showcase.png" alt="Mobile Device Bridge: device rail, live log stream, embedded screen mirror, and file browser" width="100%">
</p>

Mobile Device Bridge is a local desktop app for Android and iOS developers. It replaces the usual pile of terminal windows, Finder folders, and browser tabs with a single workspace: live logs on one side, the device's files on the other, and the actions you actually reach for during a debugging session in between.

It runs entirely on your machine. The UI is served from `127.0.0.1`, there is no telemetry, and device data is only written when you choose to save it.

[![Latest release](https://img.shields.io/github/v/release/Sanxdy/mobile-device-bridge?style=flat-square&label=release)](https://github.com/Sanxdy/mobile-device-bridge/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Apple%20silicon-111111?style=flat-square&logo=apple)](https://github.com/Sanxdy/mobile-device-bridge/releases/latest)
[![Windows](https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square&logo=windows)](https://github.com/Sanxdy/mobile-device-bridge/releases/latest)
[![License](https://img.shields.io/github/license/Sanxdy/mobile-device-bridge?style=flat-square)](LICENSE)

[Download](#install) · [What it does](#what-it-does) · [See it in action](#see-it-in-action) · [Platform support](#platform-support) · [Troubleshooting](#troubleshooting) · [Build from source](#build-from-source)

---

## See it in action

![Mobile Device Bridge demo: Android logcat, embedded screen mirror, and file browser](docs/images/demo.gif)

One window, three columns: devices on the left, the live log stream in the middle, and the file browser on the right. The phone's screen opens in a side panel next to the log. No tabs to chase.

> Every screenshot and the demo below is the real app running against its own mock harness — a fake Pixel 7 and an iPad 8th Gen. Nothing shown comes from a real device or a personal log.

---

## What it does

### Live logs, without the terminal scroll

- **Android logcat** and **iOS syslog** in the same viewer.
- Level chips for **All**, **Info**, **Debug**, **Warn**, and **Error**, plus a **Hide debug** toggle.
- Filter by tag on Android, or by **process**, **subsystem**, and **category** on iOS, with a free-text line filter on both.
- Built-in presets: **Everything**, **Errors only**, **Warnings & errors**. Save your own filter combinations as presets, kept per platform.
- A 20,000-line ring buffer keeps memory flat during long sessions.
- Follow the tail automatically. Scroll up to inspect something and it pauses; return to the bottom and it resumes.
- Clear, save, or jump back to the latest line at any time.

### The phone screen, right next to the log

- Mirror an **Android** device **inside the app**, not in a separate window.
- Click, drag, scroll, and type on the mirrored screen while the log keeps running beside it.
- Device buttons: **Back**, **Home**, **Recents**, **Rotate**, **Volume**, **Notification shade**, and **Power**.
- **Fit** scales the screen to the panel; **1:1** shows it at its real pixels and scrolls.
- Drag the panel's left edge to resize it. The width is remembered.
- Pick the resolution and bitrate before you start; the panel widens to match the stream.
- Mirrored sound on **Android 11 and newer** (scrcpy 5.0.1), with a mute toggle.
- iOS devices mirror into a browser tab instead, because that is how the iOS tooling works.

### Browse the device like a folder

- Android: **Internal storage**, **app-private folders**, and **/sdcard**.
- iOS: **Device Media** over AFC and **app containers** (Developer Mode).
- Preview text, images, and file metadata before pulling anything.
- Pull a file or a whole folder with progress and a cancel button.
- Push and delete files on Android, and on iOS into Device Media or an app container.

### The device actions you keep reaching for

- Take a screenshot and save it. On iOS you can rotate it before saving.
- List installed apps, launch or stop them, install an app package, or uninstall a package.
- Reboot a device.
- Read and pull iOS crash logs.
- Recover a stuck ADB server with **Restart ADB** or **Kill ADB** — available even with no phone connected.

### Connect the way the device is in front of you

- Android over USB, `adb connect`, or Android 11+ wireless debugging with a pairing code.
- Switch a USB-connected Android phone to Wi‑Fi with one action.
- iOS over USB, with pairing and Developer Mode handled in the app.
- Unauthorized and offline devices stay in the list with a clear status instead of disappearing.
- Missing tools? The setup banner can install Android platform-tools and the pinned `pymobiledevice3` toolchain. The mirror's own helper is downloaded once and checked against a fixed checksum.

### Built to sit on a second monitor

- Fixed three-column layout: device rail, log stream, file browser.
- Four glass themes: **Dark, Smoked, Aurora, and Paper**.
- Persistent theme, last device, tag filters, presets, and mirror panel width.
- Window chrome that matches each platform.
- Local-only server on port `7800`; no account, no cloud, no telemetry.

---

## Platform support

| Capability | Android | iOS / iPadOS |
| --- | --- | --- |
| Live log stream | ✓ | ✓ |
| USB connection | ✓ | ✓ |
| Wireless connection and pairing | ✓ | ✓ |
| Browse, preview, and pull files | ✓ | ✓ |
| Push and delete files | ✓ | ✓ |
| Launch and terminate apps | ✓ | ✓ |
| Install and uninstall apps | ✓ | ✓ |
| Screenshots | ✓ | ✓ |
| Live screen mirror | ✓ | ✓ |
| Mirror inside the app | ✓ | — |
| Mirrored sound | ✓ | — |
| ADB server recovery | ✓ | — |
| Crash logs | — | ✓ |

> iOS install, screenshots, app containers, crash logs, and live mirroring need **Developer Mode** on the device. Android mirroring uses scrcpy 5.0.1, which needs Android 5.0 or newer. Mirrored sound needs Android 11+.

---

## Screenshots

### Android: logcat, files, and the phone screen in one window

![Android logcat streaming beside the file browser](docs/images/android-logcat-files.png)

### The mirrored phone screen, next to the log

![Embedded Android mirror panel showing the live device screen with mirror controls](docs/images/embedded-mirror.png)

### iOS: syslog, device identity, and crash logs

![iOS syslog with device details and crash log access](docs/images/ios-syslog-drawer.png)

### Wireless debugging and ADB recovery

![Android Wi-Fi connect, pairing, and Restart/Kill ADB controls](docs/images/wireless-adb-recovery.png)

### Four themes, same workspace

![Dark, Smoked, Aurora, and Paper glass themes](docs/images/themes-showcase.png)

---

## Install

Download the latest build from [Releases](https://github.com/Sanxdy/mobile-device-bridge/releases/latest).

| Platform | File |
| --- | --- |
| macOS 13+ on Apple silicon | `Mobile-Device-Bridge-<version>-arm64.dmg` (on GitHub, e.g. `Mobile-Device-Bridge-2.2.6-arm64.dmg`) |
| Windows 10/11 x64 | `Mobile.Device.Bridge.Setup.<version>.exe` (on GitHub, e.g. `Mobile.Device.Bridge.Setup.2.2.6.exe`) |

The builds are **unsigned**. That is expected for this project and does not affect how the app works.

### macOS

1. Open the DMG and drag **Mobile Device Bridge** into **Applications**.
2. The first time, right-click the app and choose **Open** instead of double-clicking.
3. When macOS asks whether the app may find devices on your local network, choose **Allow**.

If macOS blocks the app after an update, open **System Settings → Privacy & Security** and choose **Open Anyway**.

### Windows

1. Run the installer.
2. If SmartScreen appears, choose **More info → Run anyway**.
3. Some phone manufacturers still require their own USB driver for ADB. If the phone does not appear over USB, install the OEM driver and reconnect.

### First launch

If ADB or the iOS toolchain is missing, a banner appears at the top of the app:

- **Install ADB** downloads Android platform-tools into the app's data folder.
- **Install iOS toolchain** installs the pinned `pymobiledevice3` version into an isolated environment. It uses `uv` when available, otherwise Python 3 with `venv`.

No global installation is required, and nothing is added to your project.

---

## Quick start

### Android over USB

1. On the phone, enable **Developer options** and **USB debugging**.
2. Connect the cable and accept **Allow USB debugging** on the phone.
3. Select the device in the left rail and press **Start**.
4. The log stream begins in the centre column. Use the file browser on the right to inspect storage.
5. Press **Mirror** in the rail to open the phone's screen in its own panel.

### Android over Wi-Fi

**Android 11 and newer**

1. On the phone, open **Developer options → Wireless debugging**.
2. Choose **Pair device with pairing code**.
3. In the app, open **Pair a new phone**, enter the `host:port` and six-digit code shown on the phone, then press **Pair**.
4. Connect to the address the app fills in, or enter the phone's `host:5555` address.

**Older Android, or a phone already on USB**

1. Select the USB device.
2. Press **Switch to Wi-Fi**.
3. Unplug the cable and press **Connect**.

If the phone or router cannot be reached, see [“No route to host” on macOS](#no-route-to-host-on-macos).

### iOS / iPadOS

1. Connect the device over USB and tap **Trust** on the device.
2. If prompted, install the iOS toolchain from the setup banner.
3. Select the device in the left rail and press **Start**.
4. For app containers, screenshots, and crash logs, enable **Developer Mode** on the device.

---

## Troubleshooting

### "No route to host" on macOS

macOS Local Network privacy can block the ADB server that the app starts. The symptom is specific: the same `adb connect` works from Terminal but fails from the app, and it can fail for every address on your Wi-Fi, not just the phone.

Fix it once:

1. Open **System Settings → Privacy & Security → Local Network**.
2. Turn on **Mobile Device Bridge**.
3. In the app, press **Restart ADB**, then **Connect**.

Version 2.1.4 and newer declare this permission and show the hint when the error occurs. Because the app is unsigned, macOS may ask again after a reinstall or an update.

### The phone shows as unauthorized or offline

- Unlock the phone and accept the **Allow USB debugging** prompt.
- Press **Restart ADB**, then reconnect the cable.
- On Android, revoke USB debugging authorizations in Developer options and accept the prompt again.

### ADB is stuck

Use **Restart ADB** in the left rail. It works with no device attached. **Kill ADB** stops the server completely; the next action starts it again.

### The mirror will not start

- The device must be authorized and in the `device` state. An offline or unauthorized phone cannot be mirrored.
- The first start downloads the mirror helper. That needs internet access once; afterwards it is cached in the app's data folder.
- Mirrored sound needs Android 11 or newer. On older devices the mirror still starts, without sound.
- Check **Restart ADB** first. A stuck ADB server is the most common cause.

### Taps land in the wrong place in the mirror

They should not. Taps are mapped against the drawn phone image, so resizing the panel keeps the same phone pixel under the cursor. If a tap still misses, switch to **1:1** and try again.

### Port 7800 is already in use

The app starts its own local server on `127.0.0.1:7800` and replaces a stale listener from an older build. If another application is holding the port, close it and relaunch Mobile Device Bridge. This app is the successor to `adb-unity-logcat-viewer`; the two are not meant to run at the same time.

### iOS tools are missing

Open the setup banner and choose **Install iOS toolchain**. If the install fails, make sure `uv` or Python 3 with `venv` is available, then retry. The app installs `pymobiledevice3` into its own data folder and does not modify your system Python.

---

## Build from source

### Requirements

- Node.js 22.12 or newer (Electron 44's engine requirement)
- npm
- macOS 13+ on Apple silicon, or Windows 10/11 x64
- Android platform-tools for Android features
- `uv` or Python 3 for the iOS toolchain

### Run it

```bash
git clone https://github.com/Sanxdy/mobile-device-bridge.git
cd mobile-device-bridge
npm ci
npm run desktop
```

To run only the local server and open the UI in a browser:

```bash
npm start
# http://127.0.0.1:7800
```

### Test

```bash
npm test
```

The suite starts the server in mock mode with fake `adb` and `pymobiledevice3` binaries. It covers device merging, Android routes, iOS routes, the mirror protocol, and the frontend lifecycle.

### Package

```bash
npm run build:mac   # macOS arm64 DMG
npm run build:win   # Windows x64 NSIS installer
```

Artifacts are written to `dist/`. Builds are unsigned.

---

## Project layout

```text
server.js            local HTTP API and static file server
lib/
  core.cjs           SSE hub, preview helpers, pull jobs
  devices.cjs        adapter registry and device merging
  android.cjs        adb adapter
  ios.cjs            pymobiledevice3 adapter
  ios-tool.cjs       iOS toolchain discovery and setup
  ios-syslog.cjs     iOS syslog capture
  scrcpy-mirror.cjs  Android screen mirror over scrcpy
  ws.cjs             WebSocket server for the mirror stream
  paths.cjs          app data and preview paths
  errors.cjs         error codes and user-facing messages
electron/            desktop shell, window, and server lifecycle
index.html           the entire renderer UI
tests/               mock-backed integration and lifecycle tests
docs/images/         screenshots and demo media
```

The Electron shell starts `server.js` as a child process on `127.0.0.1:7800`, waits for the health endpoint to report the matching version, and loads the UI. Logs stream over Server-Sent Events. Pull jobs run asynchronously so the window stays responsive. The mirror runs its own WebSocket on the same local server, and video and audio are decoded in the renderer with WebCodecs.

---

## Privacy

Mobile Device Bridge is a local tool:

- The HTTP server binds to `127.0.0.1` only.
- There is no analytics, telemetry, account, or remote service.
- Logs live in memory and are capped at 20,000 lines.
- Files are written only when you pull, save, or screenshot them.
- Device credentials and pairing codes are passed to `adb` or `pymobiledevice3`; they are not sent anywhere else.
- The only automatic downloads are the mirror helper (scrcpy-server, once, from the scrcpy release page, verified against a pinned SHA-256 checksum) and, when you ask, Android platform-tools and the iOS toolchain.

---

## Known limits

- macOS and Windows builds are unsigned.
- macOS builds are Apple silicon only; Windows builds are x64 only.
- One log stream runs at a time.
- The mirror panel cannot grow wider than the window; on a narrow window the stage scrolls.
- iOS mirroring needs iOS/iPadOS 27+ and a supported device, and it opens in a browser tab rather than inside the app.
- Mirrored sound needs Android 11+.
- The Windows installer has not been run on a physical Windows machine yet.
- iOS file push and delete are implemented for Device Media and app containers, but have not been exercised on a physical iOS device yet.
- The app uses port `7800`, the same port as the older `adb-unity-logcat-viewer`.
- Wireless ADB behaviour depends on the phone, the router, and macOS Local Network permission.

---

## License

[MIT](LICENSE) © 2026 Sanxdy

Android and ADB are trademarks of Google LLC. iOS, iPadOS, and macOS are trademarks of Apple Inc. The mirror is built on [scrcpy](https://github.com/Genymobile/scrcpy), which is licensed under the Apache License 2.0. This project is not affiliated with any of those projects.