# Platform qualification matrix

Songseal is a prerelease application. Packaging configuration describes intended targets; it is not a supported-platform guarantee. The final frozen RC, signed installation, minimum OS versions, physical-device QA, and offline observation must be recorded before public support is declared.

## Security support tiers

Songseal runs in places that protect it in very different ways, so "offline" does not mean the same thing in each. A tier says what stops data leaving if hostile code gets into the page. It does not say that a platform is approved for release. That is the table under "Release status".

| Tier | Where | What stops the network |
| --- | --- | --- |
| **1. Refused by the system** | Android app | The app does not ask for the INTERNET permission, so Android refuses its connections and name lookups. |
| **2. Blocked by the app** | Desktop apps, iPhone app | Songseal's own settings, applied outside the page. The system would allow the connection if they failed. |
| **3. Blocked by the browser** | Chromium 152 or later, from a host that sends both headers with every response | The browser, for as long as every response carries the headers. |
| **4. Partly blocked** | Chromium without the headers, Firefox, Safari | The page's own policy, and the headers if the host sends them. Hostile page code can still get out. |
| **5. Not assessed** | Everything else | Nothing is claimed. |

Tiers 1 to 3 are not equal to each other. For a sensitive message, use an app rather than the web version. In tier 4, treat Songseal as a page that does not contact anyone by itself, not as one that cannot.

### What each one rests on

Status words: **verified** means a test with a working control passed on the commit named below. **Partly verified** means that some of the claim has only been tested on a stand-in, or not at all.

| Environment | Tier | Protection | Status | Limits |
| --- | --- | --- | --- | --- |
| Desktop app: Windows x64, Mac with Apple silicon, Linux x64 | 2 | All browser traffic goes to a proxy that cannot exist, no name resolves, WebRTC may not use UDP, and requests outside the app's files are refused. The page gets no device permissions except copying text and keeping its storage. | Verified on GitHub's machines, unsigned | No physical machine, and no signed build. The automated check tries a web request, new windows and the device permissions. WebRTC and name lookups were tried once by hand, on Linux. |
| Desktop app: Windows on ARM, Mac with Intel | 2 by design | The same code | Not verified | The network observation has not run there. |
| Android app | 1 | No INTERNET permission. The app also blocks page requests itself. | Verified on an Android 15 emulator | No physical phone. The hostile page routes were not tried here, because the system refuses every connection from the app. Keyboards and apps you share to have their own network access. |
| iPhone app | 2 | WebKit rules block every web address, every app file carries the page's policy, WebRTC is removed from every frame, and the page may make only the native calls Songseal uses. Writing Tools and third-party keyboards are off. | Partly verified: 28 routes and 18 native calls blocked in a simulator | iPhone has no switch that denies an app the network. A simulator uses the Mac's network, and no iPhone build exists yet. |
| iPad | 5 | The same code as iPhone | Not verified | Never tested. |
| Chromium 152 or later, with both headers | 3 | `Content-Security-Policy` and `Connection-Allowlist` from the host | Verified in Chromium | One response without the headers reopens WebRTC. Extensions and the browser's own services are outside this. |
| Chromium, without the headers | 4 | The policy inside the page | Verified: 9 of 17 routes work | See the route table. |
| Firefox | 4 | The policy inside the page. Firefox does not know `Connection-Allowlist`. | Verified in Firefox 161: 8 of 17 routes work, 7 with the headers | See the route table. |
| Safari | 4 | The policy inside the page. Safari does not know `Connection-Allowlist`. | Verified in Safari 27.2 on macOS: 8 of 16 routes work, 7 with the headers. Safari does not support the 17th. | See the route table. Safari on iPhone was not tested. |
| Edge, Brave, Opera and other browsers built on Chromium | 5 | Probably those of the Chromium version inside | Not verified | Such browsers add services of their own. |
| Other browsers, and web views inside other apps | 5 | Unknown | Not verified | The surrounding app can read the page. |

### Which routes work in a browser

Each route is code in the page trying to reach a listener on the same machine. In an unprotected page all 17 work, except that Safari does not support prefetch links. "Open" means that a connection, packet or name lookup arrived, even if no content did.

| Route | Chromium 158, no headers | Firefox 161 and Safari 27.2, no headers | Chromium 158, headers | Firefox 161 and Safari 27.2, headers |
| --- | --- | --- | --- | --- |
| Links that prepare a connection or look up a name | open | open | blocked | open |
| Code inside the app's worker script | open | open | blocked | blocked |
| WebRTC from an empty frame, or from an error page | open | open | blocked | open |
| Opening a new window, or leaving the page | open | open | blocked | open |
| Sending a form | connection only | blocked | blocked | blocked |
| WebRTC from one page served without the headers | open | open | **open** | open |

`fetch`, images, WebSocket, beacons, WebTransport, prefetch links, framed app files and WebRTC in the main page were blocked in every case.

### Headers on every response

The host must send both headers in [web-headers.json](web-headers.json) with every response, including errors. Hostile page code can open any address on its own site, and can cause an error by using a very long address or setting very large cookies. If that one answer has no headers, WebRTC works from it. The route "WebRTC from a page without headers" shows this in every browser.

Check a host with `node scripts/check-web-headers.mjs https://your-host/`. It asks for 16 kinds of response. No public host has been checked, because Songseal has none. `npm run preview` passes, and CI repeats that check. Before December 2026 it sent its error responses without the headers.

### System services

Some network use belongs to the system rather than to Songseal, even when Songseal is the cause.

- **Counted.** The listeners in the hostile page tests count what arrives, whichever process sent it. Name lookups go to a name server run by the test, so lookups made by the system for the app count too. On iPhone the network observer also searches the traffic of every process for a name that only the test used.
- **Named, not judged.** macOS and Windows name the process behind each connection. A system service working on its own behalf is listed in the report but does not fail the check. macOS records no process for some packets. Their addresses are listed too, and a pass does not cover them.
- **Not seen.** A service that sends app data in encrypted form, under its own name and to its own server, cannot be told apart from its normal work. Examples are device backup, clipboard sync, crash reports, and the keyboard. No test here rules that out.

### Evidence

The web and iPhone results come from [PR 36](https://github.com/traverse-exchange/songseal/pull/36). GitHub keeps the logs and files of a run for a limited time.

| Claim | Commit | Job | Test |
| --- | --- | --- | --- |
| Desktop network observation and refused permissions, all three systems | 28e954a | `desktop` and `offline-linux` in "Release qualification" ([run](https://github.com/traverse-exchange/songseal/actions/runs/51499259841)) | `observe-native-network.py`, `classify-network-trace.py`, `runtime-smoke.mjs` |
| Android | 28e954a | `android` in "Build mobile" ([run](https://github.com/traverse-exchange/songseal/actions/runs/51499259759)) | `observe-android-network.py` |
| iPhone simulator, iOS 26.4 | 28e954a | `ios` in "Build mobile" (same run) | `SongsealIsolationTests.swift` |
| Chromium and the header check | 28e954a | `offline-linux` | `web-isolation-probe.mjs`, `check-web-headers.mjs` |
| Firefox 161 on Linux | 28e954a | `browsers (firefox)` | `web-isolation-probe.mjs` |
| Safari 27.2 on macOS | 28e954a | `browsers (safari)`. This job failed, because the expected Safari results had not been written down yet. The table is its output, and later runs compare against it. | `web-isolation-probe.mjs` |

These are automated checks and AI reviews. No person outside the project has audited Songseal.

## Release status

| Target | Build target | Qualification still required |
| --- | --- | --- |
| Windows x64 | NSIS and portable | Signed clean installation, upgrade/uninstall, OS network trace, storage/memory pressure, final exact-commit repeat |
| Windows ARM64 | NSIS and portable | Native ARM64 machine, runtime, signing and complete QA |
| macOS Apple Silicon | DMG and ZIP | Signed/notarized install, native runtime, OS network observation and full QA |
| macOS Intel | DMG and ZIP | Intel machine, installation, runtime and full QA |
| Linux x64 | deb. No AppImage: on Ubuntu 24.04 and later it would run without the browser sandbox | Sandboxed launch, connected/disconnected trace, installation and full QA |
| Linux ARM64 | Not qualified | No public support claim |
| Android | Debug APK for QA | Physical-device workflow, signed release package and network observation on a real device |
| iOS | Unsigned simulator build for QA | Simulator assertions, signed iPhone build, physical-device and network QA |
| iPadOS | Not qualified | Layout, sharing, lifecycle, device/network QA |
| Web | Local static application | A public host that passes the header check, and an offline hosting workflow |

## Build environment

Use Node 24.21.0 with the committed lockfile and record the npm version. npm ci must succeed without changing dependency files. The automated jobs record artifact and dependency hashes.

npm run mobile:sync builds the web application and synchronizes Android on Windows/Linux; macOS synchronizes Android and iOS. Select explicitly with npm run mobile:sync -- android or npm run mobile:sync -- ios. Native iOS build and simulator qualification require macOS/Xcode. No Windows developer-mode or symlink permission changes are required for Android development.

## Device QA evidence

For every supported OS/architecture, record exact RC, artifact hash, OS build, signing status, device class, steps, expected and observed result, timestamps, redacted evidence, and reviewer. Cover clean install, upgrade, permissions, file pickers, audio, sharing, background/resume, auto-lock, reboot, recovery, low storage/memory, cross-platform saved-file exchange and uninstall. Include network-enabled and disconnected operation.

Minimum supported OS versions remain unapproved until vendor requirements and actual testing are reconciled. Simulator checks do not close physical-device rows. A tested development machine does not establish a minimum supported OS.
