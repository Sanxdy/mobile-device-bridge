# Changelog

All notable changes to **Mobile Device Bridge** are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions follow [Semantic Versioning](https://semver.org/) — MAJOR.MINOR.PATCH.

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
