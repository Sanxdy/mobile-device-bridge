# Mobile Device Bridge

**Android logcat, iOS syslog, and device files in one desktop window.**

<p align="center">
  <img src="docs/images/hero-showcase.png" alt="Mobile Device Bridge: device rail, live log stream, and file browser in one window" width="100%">
</p>

Mobile Device Bridge is a local desktop app for Android and iOS developers. It replaces the usual pile of terminal windows, Finder folders, and browser tabs with a single workspace: live logs on one side, the device's files on the other, and the actions you actually reach for during a debugging session in between.

It runs entirely on your machine. The UI is served from `127.0.0.1`, there is no telemetry, and device data is only written when you choose to save it.

[![Latest release](https://img.shields.io/github/v/release/Sanxdy/mobile-device-bridge?style=flat-square&label=release)](https://github.com/Sanxdy/mobile-device-bridge/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Apple%20silicon-111111?style=flat-square&logo=apple)](https://github.com/Sanxdy/mobile-device-bridge/releases/latest)
[![Windows](https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square&logo=windows)](https://github.com/Sanxdy/mobile-device-bridge/releases/latest)
[![License](https://img.shields.io/github/license/Sanxdy/mobile-device-bridge?style=flat-square)](LICENSE)

[Download](#install) · [What it does](#what-it-does) · [See it in action](#see-it-in-action) · [Troubleshooting](#troubleshooting) · [Build from source](#build-from-source)

![Mobile Device Bridge: Android logcat, iOS syslog, and device files in one window](docs/images/hero-showcase.png)

---

## See it in action

![Mobile Device Bridge demo: Android logcat, file browser, and device controls](docs/images/demo.gif)

One window, three columns: devices on the left, the live log stream in the middle, and the file browser on the right. No tabs to chase.

> All screenshots and the demo use simulated data from the app's own mock harness — a Pixel 7 and an iPad 8th Gen. Nothing shown comes from a real device or a personal log.

---

## What it does

### Live logs, without the terminal scroll

- **Android logcat** and **iOS syslog** in the same viewer.
- Level pills for verbose, debug, info, warn, error, and fatal.
- Filter by tag on Android, or by process, subsystem, category, and message on iOS.
- Save filter combinations as presets, per platform.
- A 20,000-line ring buffer keeps memory flat during long sessions.
- Follow the tail automatically. Scroll up to inspect something and it pauses; return to the bottom and it resumes.
- Clear, save, or jump back to the latest line at any time.

### Browse the device like a folder

- Android internal storage, app-private folders, and `/sdcard`.
- iOS app containers and AFC-visible directories.
- Preview text, images, and file metadata before pulling anything.
- Pull a file or a whole folder with progress and a cancel button.
- Push and delete files on Android.
- See file size and modified time at a glance.

### The device actions you keep reaching for

- Take a screenshot, rotate it, and save it.
- List installed apps, launch them, terminate them, install an APK, or uninstall a package.
- Reboot a device.
- Read and pull iOS crash logs.
- Mirror a supported iOS device in a separate window.
- Recover a stuck ADB server with **Restart ADB** or **Kill ADB** — available even with no phone connected.

### Connect the way the device is in front of you

- Android over USB, `adb connect`, or Android 11+ wireless debugging with a pairing code.
- Switch a USB-connected Android phone to Wi-Fi with one action.
- iOS over USB, with pairing and Developer Mode handled in the app.
- Unauthorized and offline devices stay visible with a clear status instead of disappearing from the list.
- Missing tools? The setup banner can install Android platform-tools and the pinned `pymobiledevice3` toolchain.

### Built to sit on a second monitor

- Fixed three-column layout: device rail, log stream, file browser.
- Four glass themes: Dark, Aurora, Smoked, and Paper.
- Persistent theme, last device, tag filters, and presets.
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
| Push and delete files | ✓ | — |
| Launch and terminate apps | ✓ | ✓ |
| Install and uninstall apps | ✓ | ✓ |
| Screenshots | ✓ | ✓ |
| Live device mirror | — | ✓ |
| ADB server recovery | ✓ | — |

iOS install, screenshots, app containers, crash logs, and mirroring need Developer Mode. Live mirroring also needs iOS/iPadOS 27 or newer and a supported device.

---

## Screenshots

### Android: logcat and files together

![Android logcat streaming beside the device file browser](docs/images/android-logcat-files.png)

### iOS: syslog, device identity, and crash logs

![iOS syslog with device details and crash log access](docs/images/ios-syslog-drawer.png)

### Wireless debugging and ADB recovery

![Android Wi-Fi connect, pairing, and Restart/Kill ADB controls](docs/images/wireless-adb-recovery.png)

### Four themes, same workspace

![Dark, Aurora, Smoked, and Paper glass themes](docs/images/themes-showcase.png)

---

## Install

Download the latest build from [Releases](https://github.com/Sanxdy/mobile-device-bridge/releases/latest).

| Platform | File |
| --- | --- |
| macOS 13+ on Apple silicon | `Mobile-Device-Bridge-<version>-arm64.dmg` |
| Windows 10/11 x64 | `Mobile Device Bridge Setup <version>.exe` |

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
4. For app containers, screenshots, crash logs, and mirroring, enable **Developer Mode** on the device.

---

## Troubleshooting

### “No route to host” on macOS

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

### Port 7800 is already in use

The app starts its own local server on `127.0.0.1:7800` and replaces a stale listener from an older build. If another application is holding the port, close it and relaunch Mobile Device Bridge. This app is the successor to `adb-unity-logcat-viewer`; the two are not meant to run at the same time.

### iOS tools are missing

Open the setup banner and choose **Install iOS toolchain**. If the install fails, make sure `uv` or Python 3 with `venv` is available, then retry. The app installs `pymobiledevice3` into its own data folder and does not modify your system Python.

---

## Build from source

### Requirements

- Node.js 20 or newer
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

The suite starts the server in mock mode with fake `adb` and `pymobiledevice3` binaries. It covers device merging, Android routes, iOS routes, and the frontend lifecycle.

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
  paths.cjs          app data and preview paths
electron/            desktop shell, window, and server lifecycle
index.html           the entire renderer UI
tests/               mock-backed integration and lifecycle tests
docs/images/         screenshots and demo media
```

The Electron shell starts `server.js` as a child process on `127.0.0.1:7800`, waits for the health endpoint to report the matching version, and loads the UI. Logs stream over Server-Sent Events. Pull jobs run asynchronously so the window stays responsive.

---

## Privacy

Mobile Device Bridge is a local tool:

- The HTTP server binds to `127.0.0.1` only.
- There is no analytics, telemetry, account, or remote service.
- Logs live in memory and are capped at 20,000 lines.
- Files are written only when you pull, save, or screenshot them.
- Device credentials and pairing codes are passed to `adb` or `pymobiledevice3`; they are not sent anywhere else.

---

## Known limits

- macOS and Windows builds are unsigned.
- macOS builds are Apple silicon only; Windows builds are x64 only.
- One log stream runs at a time.
- iOS live mirroring needs iOS/iPadOS 27+ and Developer Mode.
- The macOS app uses port `7800`, the same port as the older `adb-unity-logcat-viewer`.
- Wireless ADB behaviour depends on the phone, the router, and macOS Local Network permission.

---

## License

[MIT](LICENSE) © 2026 Sanxdy

Android and ADB are trademarks of Google LLC. iOS, iPadOS, and macOS are trademarks of Apple Inc. This project is not affiliated with either company.
