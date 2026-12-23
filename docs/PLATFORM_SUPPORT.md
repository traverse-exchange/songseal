# Platform qualification matrix

Songseal is a prerelease application. Packaging configuration describes intended targets; it is not a supported-platform guarantee. The final frozen RC, signed installation, minimum OS versions, physical-device QA, and offline observation must be recorded before public support is declared.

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
| Web | Local static application. The host must send the headers in [web-headers.json](web-headers.json) with every response, error pages included; `npm run preview` does | Named browser/version matrix and offline hosting workflow |

## Build environment

Use Node 24.21.0 with the committed lockfile and record the npm version. npm ci must succeed without changing dependency files. The automated jobs record artifact and dependency hashes.

npm run mobile:sync builds the web application and synchronizes Android on Windows/Linux; macOS synchronizes Android and iOS. Select explicitly with npm run mobile:sync -- android or npm run mobile:sync -- ios. Native iOS build and simulator qualification require macOS/Xcode. No Windows developer-mode or symlink permission changes are required for Android development.

## Device QA evidence

For every supported OS/architecture, record exact RC, artifact hash, OS build, signing status, device class, steps, expected and observed result, timestamps, redacted evidence, and reviewer. Cover clean install, upgrade, permissions, file pickers, audio, sharing, background/resume, auto-lock, reboot, recovery, low storage/memory, cross-platform saved-file exchange and uninstall. Include network-enabled and disconnected operation.

Minimum supported OS versions remain unapproved until vendor requirements and actual testing are reconciled. Simulator checks do not close physical-device rows. A tested development machine does not establish a minimum supported OS.
