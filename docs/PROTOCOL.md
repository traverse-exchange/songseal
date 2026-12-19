# Songseal message embedding protocol

Songseal hides an authenticated ciphertext in the least significant bits of 16-bit PCM WAV audio. This document summarizes the on-disk format for reviewers and integrators. The canonical implementation lives under `src/lib/`.

## Cryptography

| Parameter | Value |
| --- | --- |
| Message encryption | AES-256-GCM |
| Key derivation | PBKDF2-HMAC-SHA256, 600,000 iterations |
| Salt | 128-bit random per message (also embedded in LSB stream for v2) |
| IV | 96-bit random per message |
| Stego key | Separate HKDF/PBKDF2-derived key for LSB channel |

Wrong passwords and truncated or tampered payloads fail GCM authentication without leaking plaintext.

## Steganography channel

- **Sample format:** signed 16-bit PCM (`Int16Array`), mono or interleaved multi-channel.
- **Embedding:** keyed spread-spectrum LSB writes across samples; capacity scales with audio duration.
- **Format v2 (current):** no plaintext magic header in LSBs. A random salt and length-derived placement precede ciphertext.
- **Format v1 (legacy):** included a detectable `SS01` marker; still decrypted for older files.

## File requirements

- Encoded output is always **lossless WAV**. Lossy re-encoding (MP3, AAC, OGG with lossy codecs, streaming transcoding) destroys LSB payload.

## Desktop vs web

The same protocol runs in the browser and in the Electron desktop shell. The desktop build adds an offline network policy and native save dialogs; it does not change the stego or crypto layout.