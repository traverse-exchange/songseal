# Songseal

Songseal is a fully local web app for hiding authenticated, encrypted messages inside music files.

Everything runs in the browser. Audio, messages, and passwords never leave the device.

## What it does

- **Encrypt** a message into a lossless WAV using AES-256-GCM and keyed LSB spread-spectrum steganography
- **Decrypt** an encoded WAV with the password
- **Create** strong passwords or Diceware-style passphrases
- **Store** labeled passwords in a local encrypted vault
- **Hand off** a password in person with a locally generated QR pass card

## Why this is not Morse code or dictation

Songseal does not hide information in audible tones, speech, or rhythm. It encrypts the message first, then scatters the ciphertext bits across the song’s 16-bit PCM samples. The encoded track is meant to sound identical to the original.

Keep the output as WAV. Converting it to MP3, AAC, or a streaming format will destroy the hidden payload.

## Cryptography

- PBKDF2-SHA256 with 600,000 iterations and a fresh 128-bit salt
- Separate AES-256-GCM key and steganography permutation key
- Fresh 96-bit IV for every message
- Header metadata scattered with a public permutation so the decoder can recover the salt
- Ciphertext bits scattered with the password-derived permutation
- Wrong passwords and tampered audio fail authentication without revealing partial plaintext

## Local development

```bash
npm install
npm test
npm run dev
```

The app is served at `http://127.0.0.1:43123`.

## Word list

Passphrases use the EFF large wordlist by Joseph Bonneau / Electronic Frontier Foundation, licensed under [CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/).
Source: https://www.eff.org/deeplinks/2016/07/new-wordlists-random-passphrases
