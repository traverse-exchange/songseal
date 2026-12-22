# Songseal message embedding protocol

Songseal hides an authenticated ciphertext in the least significant bits of 16-bit PCM WAV audio. This document summarizes the on-disk format for reviewers and integrators. The canonical implementation lives under `src/lib/`.

## Cryptography

| Parameter | Value |
| --- | --- |
| Message encryption | AES-256-GCM |
| Key derivation | PBKDF2-HMAC-SHA256, 600,000 iterations |
| Salt | 128-bit random per message (also embedded in the LSB stream from v2 on) |
| IV | 96-bit random per message |
| Stego key | The second half of the 512-bit PBKDF2 output |

Wrong passwords and truncated or tampered payloads fail GCM authentication without leaking plaintext.

## Steganography channel

- **Sample format:** signed 16-bit PCM (`Int16Array`), mono or interleaved multi-channel.
- **Embedding:** keyed spread-spectrum LSB writes across samples; capacity scales with audio duration.
- **Format v4 (current):** the only format the app writes. The [specification](../SPECIFICATION.md) defines it.
- **Formats v3, v2 and v1 (legacy):** still decrypted for older files. v1 included a detectable `SS01` marker.

## File requirements

- Encoded output is always **lossless WAV**. Lossy re-encoding (MP3, AAC, OGG with lossy codecs, streaming transcoding) destroys LSB payload.

## Desktop vs web

The same protocol runs in the browser and in the Electron desktop shell. The desktop build adds an offline network policy and native save dialogs; it does not change the stego or crypto layout.