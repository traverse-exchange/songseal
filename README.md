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

See **[THREAT_MODEL.md](./THREAT_MODEL.md)** for what Songseal does and does not protect against, including format v2 (no static LSB header in new encodings).

## Run locally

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

## Word list

Passphrases use the EFF large wordlist by Joseph Bonneau / Electronic Frontier Foundation, licensed under [CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/).
Source: https://www.eff.org/deeplinks/2016/07/new-wordlists-random-passphrases
