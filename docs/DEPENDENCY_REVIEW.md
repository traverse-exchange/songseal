# Release dependency review

The application and build tools use the committed package.json and package-lock.json. CI must use npm ci without replacing either file from an artifact or resolving a new version during qualification.

## Desktop packaging remediation

The prior consolidated candidate removed high-severity findings with tar 8.0.2 and semver 7.8.6. Its full audit still reported 11 moderate findings through electron-builder's legacy glob/minimatch tree.

This candidate updates @electron/asar to 4.3.4 and the minimatch 9/10 consumers to 11.0.20. The reviewed consumers use the named minimatch API. asar 4 is an ES module; Node 24 and the builder's dynamic-import path are required. All platform installers must be built and exercised before acceptance.

The remaining temp -> rimraf 2 -> glob 7 path is replaced with a committed, MIT-licensed temp compatibility fork under vendor/temp. Its only source change replaces legacy recursive cleanup with Node fs.rm/fs.rmSync, preserving callback and synchronous entry points. There is no installation-time source patch.

## Property-list parser remediation

On 2026-12-21 the audit began reporting [GHSA-rwwr-mcmf-whxp](https://github.com/advisories/GHSA-rwwr-mcmf-whxp), uncontrolled recursion in the binary parser of plist before 5.0.1. The affected copies come from electron-builder and the Capacitor CLI. The CLI is listed as a production dependency, so npm audit --omit=dev also reports its copy. Neither copy is shipped in the desktop app: the electron-builder files list in package.json excludes node_modules, and the application code does not load plist. Neither tool has a release that uses a fixed version, so plist is overridden to 5.0.1, the first fixed release.

plist 5 is an ES module, which Node 24 can load from the CommonJS build tools. It returns binary data as Uint8Array instead of Buffer. That can affect native-run when it deploys to a connected iPhone; this project does not use that path. Remove the override when the build tools adopt a fixed version.

## Acceptance evidence

Run a clean npm ci, npm audit --json, npm audit --omit=dev --json, the complete test suite, npm run desktop:build, npm run mobile:sync, and all supported desktop packaging targets. Retain the reports with the exact candidate commit and lockfile hash. A clean advisory report covers the registry's current database; it does not establish absence of unknown vulnerabilities.

Packaging API regression tests exercise asar archive creation/extraction and synchronous/asynchronous temp cleanup with synthetic data. Cross-platform packaging and native runtime results remain separate release gates.
