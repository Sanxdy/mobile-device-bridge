# Changelog

All notable changes to **Mobile Device Bridge** are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions follow [Semantic Versioning](https://semver.org/) — MAJOR.MINOR.PATCH.

---

## [2.2.6] — 2026-12-09

### Fixed
- **Taps land where you click after resizing the mirror panel in Fit mode.** Fit stretches the canvas element to the panel while the phone image is letterboxed inside it, and the touch math measured the whole element box. As soon as the panel aspect differed from the phone's, every tap drifted towards the image centre. Clicks are now mapped against the drawn phone image, so resizing keeps taps on the same phone pixel.
- **Clicks on the black letterbox bars do nothing** instead of being clamped to the nearest screen edge, so a stray press beside a narrow phone no longer taps the screen edge.

### Verified
- New UI checks simulate taps at the top edge, the centre, and the letterbox of a resized Fit panel and assert the exact device coordinates, including the same pixel before and after a resize.
- Total: Electron UI **223/223**, npm suites **5/5**.

## [2.2.5] — 2026-12-09

### Fixed
- **The left rail is usable again with no device attached.** The "No device selected" message was a fixed layer stretched over the whole window, sitting on top of the rail, so the Wi-Fi address field, Connect, Pair, Rescan and the ADB recovery buttons could not be clicked exactly when they were needed. The message now lives inside the log stream pane and no longer covers any control.
- **The Device panel opens with no device** instead of being a disabled button. It shows a short "no device" note with **Rescan devices** and **Connect over Wi-Fi**, which opens the rail form and focuses the address field.

### Verified
- New UI regression checks hit-test the rail controls with zero devices and assert the empty layer stays inside the stream pane; both fail if the old full-window layer returns.
- Device-only controls (Apps, Pull, file browsing) still stay disabled without a device.

## [2.2.4] — 2026-12-08

### Fixed
- **Mirrored sound is back.** The audio stream was handed to the browser with scrcpy's own packet headers still attached: a 4-byte `opus` codec tag, then an 8-byte timestamp and 4-byte length per packet. The Opus decoder rejected every packet, so the mirror was silent even though audio was being captured all along. Audio is now demuxed to bare Opus payloads, the same way video already was.
- **The `OpusHead` identification packet is used as decoder configuration** instead of being decoded as audio, so the decoder gets the real channel count and sample rate.

### Verified
- Live end-to-end through the app's own pipeline: **325 packets in, 325 decoded frames, 311,688 samples, 0 errors**, decoder configured as Opus 48 kHz stereo.
- A regression test now fails if audio packets are ever forwarded with their framing headers.

## [2.2.3] — 2026-12-08

### Fixed
- **The mirror no longer pretends to run after it dies.** Audio and status notices shared frame type `0x03`, so the audio decoder swallowed the "stopped" notice and the panel stayed frozen on the last picture with Stop still showing. Status now has its own frame type (`0x04`), and an unexpected socket close also returns the panel to Idle instead of leaving a stale frame.

## [2.2.2] — 2026-12-08

### Fixed
- **The mirror panel now resizes to the phone's resolution.** 1:1 used to enlarge only the canvas inside a fixed-width panel, so the screen was still cut off at the panel edge. The panel itself widens to the stream (measured: 560 px to 1104 px for a 1024 px screen), so nothing is truncated.
- **The Fit/1:1 panel cap no longer fights the drawer's 92% width limit**, which would have stopped the panel short on narrower windows.

### Added
- **Always-visible drag handle** on the mirror panel's left edge, with an ew-resize cursor and keyboard support (arrow keys, Shift for bigger steps). The panel width is remembered.

## [2.2.1] — 2026-12-08

### Fixed
- **Mirror no longer stuck at a small size.** The Mirror panel was a fixed 480 px column, so a 1024 px stream was always shrunk to about 521 px. The panel is now resizable by dragging its edge (380 px to 96% of the window) and the canvas fills it.
- **Added a 1:1 mode.** "Fit" scales the phone screen to the panel; "1:1" shows the stream at its real pixels and scrolls, so the resolution you pick is the resolution you see. The choice is remembered.
- **The placeholder text no longer crushes to one character per line** in 1:1 mode.

### Added
- **Mirrored sound now plays.** Audio-out is captured as Opus and decoded in-app, with a Sound toggle to mute. Devices that cannot capture audio (Android 10 or older) restart video-only instead of failing, and the result says so.

## [2.2.0] — 2026-12-08

### Added
- **Android screen mirroring inside the app**, powered by scrcpy 5.0.1. A new Mirror drawer shows the phone screen on a canvas in the main window, with tap, swipe, scroll, text entry, Android navigation keys, rotate and power. No separate scrcpy window.
- Quality (560 / 1024 / native short side) and bitrate (2 / 4 / 8 / 16 Mbps) selectors, plus a live connection status.
- scrcpy server resolver and downloader pinned to 5.0.1 with SHA-256 verification, sharing the app's existing ADB server so there is only one adb process.
- Zero-dependency WebSocket server (RFC 6455) for the mirror video and control channel.
- New `mirror` capability for authorized Android devices, with `POST /api/android/mirror/start`, `/stop`, `GET /api/android/mirror/status`, `/capability`, and a `/api/android/mirror/ws` upgrade route.

### Fixed
- Mirror processes and their WebSocket clients are cleaned up when the device disconnects, when ADB is killed or restarted, and when the app quits.

### Tests
- `tests/test-android-mirror.cjs` added; Electron UI suite extended to 204 checks. 5/5 test suites pass.

---

## [2.1.5] — 2026-12-03

### Added
- A professional README covering positioning, install instructions, platform support, feature walkthrough, quick start, troubleshooting, privacy, and build-from-source steps.
- `docs/images/` visual set: animated demo, hero banner, Android logcat and file browser, iOS syslog and device drawer, wireless ADB recovery, and all four themes.

---

## [2.1.4] — 2026-12-03

### Fixed
- **Log auto-follow no longer stops on its own.** Follow used to be cancelled by any scroll event, including the app's own stick-to-bottom scroll and the moment the 20,000-line ring started dropping old rows (removing a row above the viewport shifts `scrollTop`). Only a real wheel, touch or key gesture away from the bottom pauses it now, and reaching the bottom resumes it. Jump to latest appears only when follow is genuinely paused.
- **No stutter once the ring fills.** Every incoming line re-scrolled to the bottom, and reading `scrollHeight` forced the browser to lay out all 20,000 rows; that cost ~6 ms per line. The scroll is now coalesced to one per frame: 25 lines at 20,000 total dropped from ~150 ms to ~1–2 ms.

### Added
- macOS **Local Network** usage description and Bonjour service declarations, so the app (and the ADB server it starts) can reach the phone over Wi-Fi instead of failing with "No route to host".
- A "No route to host" failure now explains the macOS Local Network permission and where to enable it.

---

## [2.1.3] — 2026-12-03

### Added
- **Restart ADB / Kill ADB directly in the left rail**, under the device picker and outside any collapsible box, so a hung ADB server can be recovered with no phone attached. Kill asks for a second click.

### Fixed
- **Filter preset switches no longer freeze the app.** Rows are built once and shown or hidden instead of being rebuilt, and offscreen rows skip layout and paint. With a full 20,000-line buffer a switch went from 192–266 ms to 9 ms, 46 ms and 31 ms depending on the preset.
- **Changing a level or the line filter no longer restarts the phone capture**, because only tags and syslog fields need the device-side restart. This removes the backlog replay on most switches.
- **"Warnings & errors" preset now actually filters** to warn/error/fatal; it previously showed every line.
- Appending to a full 20,000-line ring is constant time again, so a busy stream no longer stutters.

### Changed
- The build version now moves with every landed fix, so each installer contains everything announced.

---

## [2.1.2] — 2026-12-03

### Added
- **Android Wi-Fi connect without a phone attached** — the address field, Connect and Disconnect now live in the left rail and appear even with no device selected, so a phone can be reached before anything shows up in the list.
- **Wireless debugging pairing (Android 11+)** — a Pair expander takes the pairing `host:port` and the 6-digit code, calls `adb pair`, and prefills the connect address on success.
- **USB → Wi-Fi switch** — a "Switch to Wi-Fi" action runs `adb tcpip 5555` on a selected USB phone and connects to the returned address, so it can be unplugged.
- New routes: `POST /api/adb/pair`, `POST /api/adb/tcpip`; `POST /api/adb/connect` now returns the host and port it used.
- Inline USB guidance: plug in, accept *Allow USB debugging*, and the phone appears in the list.

### Changed
- The rail scrolls with a pinned footer so Clear and Save log stay reachable at 1280×720 and below.
- A disconnected device no longer leaves its file list on screen.

### Fixed
- Android devices in an unauthorized or offline state stay visible with a hint instead of disappearing.

---

## [2.1.1] — 2026-12-02

### Fixed
- **Health endpoint reports the new app name.** `GET /api/health` now returns `app: "mobile-device-bridge"` instead of the pre-rename `unity-device-viewer`, so version checks and the lifecycle test agree with the app's current identity. The startup log line was updated to match.

---

## [2.1.0] — 2026-12-02

### Changed
- **New 3-column layout from the Android app** — one screen with no tabs: left rail (device picker, quick actions, filters), centre live log stream, right file browser above the previewer. Device tools and Apps open in slide-over drawers so the three columns stay uncluttered.
- **Renamed to Mobile Device Bridge** — window title, header, bundle id (`com.sanxdy.mobiledevicebridge`), app name and installer names; copy no longer says the app is Unity-only.
- **Default log filter is All** — no Unity tag or message filter is applied on a fresh start. Built-in presets are platform-neutral (`All`, `Errors`, `Warn+`); users save their own named presets per platform.
- **New app icon** (macOS `.icns`, Windows `.ico`, PNG) built from the supplied artwork.

### Fixed
- Logcat tag placeholder now suggests generic tags instead of Unity ones.

---

## [2.0.1] — 2026-12-02

### Fixed
- **Blank screen on launch in packaged builds:** Only load `./tests/fixtures/mock-data.cjs` when `UDV_MOCK=1`, preventing `MODULE_NOT_FOUND` in packaged `app.asar` where `tests/` is excluded.

---

## [2.0.0] — 2026-12-02

First unified release. `adb-unity-logcat-viewer` and `ios-device-viewer` are now one desktop app, with both platform toolchains behind adapters. The two 1.x apps remain unchanged and available separately.

### Added
- **Unified device picker** — Android (USB/TCP) and iOS/iPadOS (USB/Wi-Fi) in one list with platform badges, capability-driven Device tab, setup warnings, and lazy toolchain install.
- **One log viewer** — Android `logcat` and iOS unified `syslog` with platform-aware presets (Unity, UnityFramework, CRASH, Errors) and a single 20,000-line ring; switching device or filters restarts the stream and clears old lines.
- **One file browser** — Android `/sdcard` and app-private storage; iOS Device Media (AFC) and App Container; list, 206-range preview, pull, pull-folder, push, and delete. Async pulls show progress and cancel with disk-space pre-check and a 30-minute media timeout.
- **Apps and device actions** — launch, terminate, install, and uninstall on both platforms; Android Restart/Kill ADB and TCP connect; iOS Pair/Trust, Developer Mode, DDI mount, Wi-Fi sync, reboot, screenshots, and `.ips` crash logs.
- **iPadOS 27+ Live mirror** — `serve-web` based mirror with HEVC guard and OS tips on older versions; no slow 1 fps polling fallback.
- **Four themes and settings migration** — Dark, Smoked, Aurora, and Paper Glass with `udv.*` keys and best-effort migration from `ulc-*` / `iosdv.*`.

### Changed
- Replaced two Electron shells and servers with one shell and one HTTP/SSE server on port 7800.
- Bundled a single installer for both platforms; the separate 1.x installers remain for rollback.
