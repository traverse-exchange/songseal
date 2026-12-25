# Songseal

<p align="center">
  <img src="./branding/master/songseal-mark.svg" width="120" height="120" alt="Songseal logo — vinyl record with seal mark and SS label" />
</p>

**Prerelease:** v4 is under release qualification. Signed public distribution and the native-device matrix are not yet approved. See [the master roadmap](docs/ROADMAP.md), [platform status](docs/PLATFORM_SUPPORT.md), and [offline qualification](docs/OFFLINE_QUALIFICATION.md).

Songseal is a fully local web app for hiding authenticated, encrypted messages inside music files.

Everything runs in the browser. Audio, messages, and passwords never leave the device.

## Features

- **Encrypt** a secret message into a lossless WAV after decoding WAV, MP3, FLAC, OGG, or M4A on the device
- **Decrypt** an encoded WAV with the password and copy the recovered message
- **Generate Demo Track** so Encrypt → Decrypt can be tried without an existing song
- **Compare** original and encoded audio with a player and waveform view
- **Create** strong random passwords or Diceware-style passphrases with an entropy meter
- **Hand off** a password in person with a locally generated QR pass card
- **Store** labeled passwords in a local encrypted vault locked by a master passphrase

Keep encoded files as WAV. Converting them to MP3, AAC, or a streaming format will destroy the hidden payload.

## Local-only architecture

Songseal has no backend. Encryption, steganography, password generation, QR rendering, and vault storage all happen in the browser:

- AES-256-GCM with a fresh 96-bit IV for every message
- PBKDF2-SHA256 with 600,000 iterations and a fresh 128-bit salt
- Separate encryption and steganography keys derived from the password
- Format **v4** steganography (default): authenticated wire body with SHA-256 counter DRBG scatter of actual payload bytes; legacy **v3**, **v2**, and **v1** WAVs still decrypt
- Keyed LSB spread-spectrum embedding across 16-bit PCM samples
- Vault auto-lock on inactivity (default 5 minutes) and optional lock when the tab is hidden
- Vault entries stored in IndexedDB, encrypted with AES-256-GCM
- No network requests for audio, messages, or passwords

Wrong passwords and tampered or re-compressed audio fail authentication without revealing partial plaintext.

See **[SPECIFICATION.md](./SPECIFICATION.md)** for the formal Songseal Audio Privacy Protocol (format v4 default, legacy v3/v2/v1, KDF, scatter algorithms, and golden test vectors).

See **[THREAT_MODEL.md](./THREAT_MODEL.md)** for what Songseal does and does not protect against, including format v4 (no static LSB header in new encodings).

## Run locally (web)

```bash
npm install
npm run dev
npm test
```

The development server is served at `http://127.0.0.1:43123`.

To make a production build:

```bash
npm run build
```

## Desktop app (Electron)

Songseal ships as a **double-clickable, designed for offline use** desktop app for **macOS, Windows, and Linux**. The Electron shell uses `contextIsolation`, `sandbox`, and no `nodeIntegration`, blocks external network traffic, and exposes a small preload bridge so **Encrypt & Save** opens the native save dialog.

### Run the desktop app in development

Builds the Electron main/preload bundle, starts Vite, and opens the desktop window against `http://127.0.0.1:43123`:

```bash
npm run desktop:dev
```

### Build installers locally

Generate icons (from `public/favicon.svg`), build the web bundle + Electron shell, then package with `electron-builder`:

```bash
npm run icons
npm run desktop:dist          # current OS
npm run desktop:dist:mac      # .dmg + .zip (arm64 & x64)
npm run desktop:dist:win      # NSIS .exe + portable .exe
npm run desktop:dist:linux    # .deb
```

Artifacts land in `release/`. `dist-electron/` holds compiled main/preload sources and is gitignored.

### Download pre-built installers

None are published yet. The **Release desktop** workflow builds and tests installers for macOS, Windows, and Linux, and **Publish release** uploads those same files once the owner approves them. See [publishing a release](docs/releases/README.md).

| Platform | Outputs |
| --- | --- |
| macOS | `.dmg`, `.zip` (Apple Silicon + Intel) |
| Windows | NSIS installer (`.exe`), portable `.exe` |
| Linux | `.deb` |

## Mobile app (iOS & Android)

Songseal ships in the same repository as a **Capacitor** shell around the identical Vite `dist/` bundle. Mobile uses the same TypeScript v4 crypto, steganography, and encrypted vault as web and desktop — no duplicated logic.

### Phase 1 Messenger (draft)

Local contacts, inbox/outbox, and opt-in history sit above the vault — see **[docs/PHASE1_MESSENGER.md](./docs/PHASE1_MESSENGER.md)** for attachment boundaries (carrier WAVs stored unencrypted for playability; hidden payload + vault metadata encrypted separately; shared passwords do not authenticate sender identity; message history **off** by default).

On native iOS and Android, **Encrypt & Save** writes the lossless WAV to app cache via `@capacitor/filesystem`, then opens the system **Share / Save to Files** sheet (`@capacitor/share`). Desktop still uses Electron’s save dialog; the browser keeps File System Access API or download fallback.

### Develop locally

```bash
npm install
npm run icons          # desktop + mobile launcher icons from public/favicon.svg
npm run mobile:sync    # Android on Windows/Linux; Android + iOS on macOS
npm run mobile:ios     # open Xcode (macOS)
npm run mobile:android # open Android Studio
```

- **iOS:** Open `ios/App/App.xcodeproj` in Xcode, pick a simulator or device, and run. For TestFlight or the App Store, configure signing (Apple Developer team, provisioning profile) and archive a release build.
- **Android:** Open the `android/` folder in Android Studio and run on an emulator or device.

`npm run mobile:sync` copies the production web build into the native projects; run it after UI or crypto changes.

### Download a test APK (no Android Studio)

Push a version tag (`v*`) or run the **Build mobile** workflow manually on GitHub Actions. The **android** job uploads a debug `.apk` artifact (`songseal-android-debug-apk`) you can sideload for testing.

### Store release signing

| Store | Notes |
| --- | --- |
| **Google Play** | Create a release keystore, set signing in Android Studio / `gradle` release config, and upload an **AAB** or signed APK from a release build (`./gradlew bundleRelease` after configuring signing). |
| **Apple App Store** | Use Xcode **Archive**, validate, and distribute with an App Store Connect app record and distribution certificate. |

The Android app does not request the `INTERNET` permission, so Android refuses connections from the app's own process. Bundled files are served inside the app.

## Verifying releases

Tagged desktop releases include `SHA256SUMS.txt`, a CycloneDX SBOM (`songseal-sbom.cdx.json`), and GitHub build provenance attestations. Step-by-step verification (checksums, SBOM review, `gh attestation verify`) and an offline checklist are in **[SECURITY.md](./SECURITY.md)**.

## Repository layout

| Path | Contents |
| --- | --- |
| [`SECURITY.md`](./SECURITY.md) | Security policy, disclosure, release verification |
| [`THREAT_MODEL.md`](./THREAT_MODEL.md) | Threat boundaries and honesty caveats |
| [`SPECIFICATION.md`](./SPECIFICATION.md) | Formal protocol spec and golden vectors index |
| [`docs/`](./docs/) | Documentation index and [protocol notes](./docs/PROTOCOL.md) |
| [`spec/`](./spec/) | Machine-readable golden test vectors |
| [`research/`](./research/) | Local experiments and benchmarks (no personal tracks in git) |
| `src/` | Web UI and crypto/stego implementation |
| `electron/` | Offline desktop shell |
| `android/`, `ios/`, `capacitor.config.ts` | Capacitor mobile shells (shared `dist/` bundle) |
| `.github/workflows/` | CI, verifiable desktop release, and mobile build pipelines |

## Third-party notices

Licences for the software, fonts and data bundled into the app are in [`THIRD_PARTY_NOTICES.txt`](./public/THIRD_PARTY_NOTICES.txt), which ships with every build. Run `npm run notices` after changing a bundled package. The Android build checks that [`android/shipped-libraries.txt`](./android/shipped-libraries.txt), which the notices use, matches what Gradle puts in the app. The Swift packages in the iPhone app are listed by hand.

## Word list

Passphrases use the EFF large wordlist by Joseph Bonneau / Electronic Frontier Foundation, licensed under [CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/).
Source: https://www.eff.org/deeplinks/2016/07/new-wordlists-random-passphrases

### Native development requirements (Capacitor 9)

Use Node.js 24, Java 21 for Android, and Xcode with the iOS 16 deployment target. Android minimum API is 26. Run `npm ci` then `npm run mobile:sync` to regenerate and normalize native configuration. The mobile CI workflow produces a debug APK and unsigned iOS simulator archive for internal QA. Compilation does not establish physical-device network isolation or release signing readiness.
