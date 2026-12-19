# Songseal cryptographic roadmap

This document describes **future** cryptographic improvements planned as separate format versions. It is not part of the shipped v4 protocol and does not change current behavior.

## Principles

- Use **established, audited implementations** only (Web Crypto, well-reviewed libraries). Songseal does not invent custom ciphers, modes, or KDF constructions.
- Preserve **full backward compatibility** via explicit format versioning (v1–v4 remain readable forever).
- Stay **local-first**: no mandatory cloud infrastructure, accounts, or online key escrow.
- Be honest about limits: Songseal does **not** claim AI-proof security, forensic undetectability, or protection against a fully compromised device.

## Random 256-bit key mode (planned)

**Problem:** Human-chosen passwords are weak under offline guessing, especially for high-threat exchanges.

**Direction:**

- Optional **random 256-bit secrets** generated with `crypto.getRandomValues` (CSPRNG).
- Standard encoding for manual transfer: base32 or hex, plus optional QR for offline handoff (same local rendering model as pass cards).
- Wire format would add a version flag distinguishing “password KDF” vs “direct key” modes while keeping AES-GCM payload layout stable where possible.

**Non-goals:** Online key backup, server-mediated key exchange, or escrow.

## Argon2id password protection (planned)

**Problem:** PBKDF2-SHA256 (600k iterations) is CPU-bound; attackers with GPUs/ASICs gain advantage. Memory-hard KDFs raise attack cost.

**Direction:**

- New format generation using **Argon2id** via an **audited** implementation (e.g. WASM or native bindings from a maintained Argon2 package).
- Publish clear parameters (memory, iterations, parallelism) in `SPECIFICATION.md` when the format ships.
- Retain PBKDF2-based v1–v4 decoders unchanged.

## Versioning and migration

| Item | Approach |
| --- | --- |
| New KDF or key mode | New `FORMAT_VERSION` and domain labels |
| Test vectors | Add golden vectors under `spec/` without altering historical fixtures |
| Encoders | Default remains current v4 until a release explicitly bumps the default |

## Related documents

- [SPECIFICATION.md](../SPECIFICATION.md) — normative v4 protocol
- [THREAT_MODEL.md](../THREAT_MODEL.md) — what Songseal does and does not protect
- [SECURITY.md](../SECURITY.md) — reporting and release verification