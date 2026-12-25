# Release dependency review

The application and build tools use the committed package.json and package-lock.json. CI must use npm ci without replacing either file from an artifact or resolving a new version during qualification.

## Desktop packaging remediation

The prior consolidated candidate removed high-severity findings with tar 8.0.2 and semver 7.8.6. Its full audit still reported 11 moderate findings through electron-builder's legacy glob/minimatch tree.

This candidate updates @electron/asar to 4.3.4 and the minimatch 9/10 consumers to 11.0.20. The reviewed consumers use the named minimatch API. asar 4 is an ES module; Node 24 and the builder's dynamic-import path are required. All platform installers must be built and exercised before acceptance.

The remaining temp -> rimraf 2 -> glob 7 path is replaced with a committed, MIT-licensed temp compatibility fork under vendor/temp. Its only source change replaces legacy recursive cleanup with Node fs.rm/fs.rmSync, preserving callback and synchronous entry points. There is no installation-time source patch.

## Property-list parser remediation

On 2026-12-21 the audit began reporting [GHSA-rwwr-mcmf-whxp](https://github.com/advisories/GHSA-rwwr-mcmf-whxp), uncontrolled recursion in the binary parser of plist before 5.0.1. The affected copies come from electron-builder and the Capacitor CLI. The CLI is listed as a production dependency, so npm audit --omit=dev also reports its copy. Neither copy is shipped in the desktop app (see [What the desktop packages contain](#what-the-desktop-packages-contain)), and the application code does not load plist. Neither tool has a release that uses a fixed version, so plist is overridden to 5.0.1, the first fixed release.

plist 5 is an ES module, which Node 24 can load from the CommonJS build tools. It returns binary data as Uint8Array instead of Buffer. That can affect native-run when it deploys to a connected iPhone; this project does not use that path. Remove the override when the build tools adopt a fixed version.

## What the desktop packages contain

The electron-builder files list in package.json admits only dist, dist-electron and package.json, and excludes node_modules. Third-party code therefore reaches the app in two ways only: Electron itself, and what Vite bundles into dist. The bundle takes code from qrcode-generator, @capacitor/core, @capacitor/synapse, @capacitor/filesystem and @capacitor/share, and font files from @fontsource/outfit and @fontsource/fraunces. A package listed as a production dependency in package.json is not shipped unless it is in that bundle.

Checked on 2026-12-25 by building unpacked x64 packages for Linux, Windows and macOS from commit 8a18250 on Linux. The app.asar was byte-identical in all three, with 38 entries, no node_modules and no plist library. There was no node_modules directory or loose JavaScript file beside it. The Info.plist files in the macOS app are Apple property lists, not the library. The macOS build stopped after the files were packaged, so its signing step did not run. The installers that CI produced were not opened, and arm64 packages were not checked.

To repeat the check on an unpacked package, run `npx asar list <resources folder>/app.asar`.

## Acceptance evidence

Run a clean npm ci, npm audit --json, npm audit --omit=dev --json, the complete test suite, npm run desktop:build, npm run mobile:sync, and all supported desktop packaging targets. Retain the reports with the exact candidate commit and lockfile hash. A clean advisory report covers the registry's current database; it does not establish absence of unknown vulnerabilities.

Packaging API regression tests exercise asar archive creation/extraction and synchronous/asynchronous temp cleanup with synthetic data. Cross-platform packaging and native runtime results remain separate release gates.
