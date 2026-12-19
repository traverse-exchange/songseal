# Songseal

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
- Format **v2** steganography: random salt plus password-keyed ciphertext (no plaintext magic in LSBs); legacy v1 WAVs still decrypt
- Keyed LSB spread-spectrum embedding across 16-bit PCM samples
- Vault auto-lock on inactivity (default 5 minutes) and optional lock when the tab is hidden
- Vault entries stored in IndexedDB, encrypted with AES-256-GCM
- No network requests for audio, messages, or passwords

Wrong passwords and tampered or re-compressed audio fail authentication without revealing partial plaintext.

See **[SPECIFICATION.md](./SPECIFICATION.md)** for the formal Songseal Audio Privacy Protocol (format v2, legacy v1, KDF, scatter algorithm, and golden test vectors).

See **[THREAT_MODEL.md](./THREAT_MODEL.md)** for what Songseal does and does not protect against, including format v2 (no static LSB header in new encodings).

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

Songseal ships as a **double-clickable, strictly offline** desktop app for **macOS, Windows, and Linux**. The Electron shell uses `contextIsolation`, `sandbox`, and no `nodeIntegration`, blocks external network traffic, and exposes a small preload bridge so **Encrypt & Save** opens the native save dialog.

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
npm run desktop:dist:linux    # .AppImage + .deb
```

Artifacts land in `release/`. `dist-electron/` holds compiled main/preload sources and is gitignored.

### Download pre-built installers

Push a version tag (for example `v1.0.1`) or run the **Release desktop** workflow manually. GitHub Actions builds on macOS, Windows, and Linux, uploads artifacts, and attaches them to the GitHub Release for that tag.

| Platform | Outputs |
| --- | --- |
| macOS | `.dmg`, `.zip` (Apple Silicon + Intel) |
| Windows | NSIS installer (`.exe`), portable `.exe` |
| Linux | `.AppImage`, `.deb` |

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
| `.github/workflows/` | CI and verifiable desktop release pipeline |

## Word list

Passphrases use the EFF large wordlist by Joseph Bonneau / Electronic Frontier Foundation, licensed under [CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/).
Source: https://www.eff.org/deeplinks/2016/07/new-wordlists-random-passphrases
