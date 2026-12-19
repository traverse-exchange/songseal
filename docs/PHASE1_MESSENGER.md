# Phase 1 — Songseal Messenger (local layer)

**Isolation:** This workstream does not modify `src/lib/crypto.ts`, `src/lib/stego.ts`, `src/lib/prng.ts`, `src/lib/wav.ts`, Web Workers, or format fixtures. Messenger features sit above the existing vault and IndexedDB storage.

## What shipped

- **Contacts** — encrypted in the vault blob (`VaultPayload.messenger.contacts`).
- **Inbox / Outbox** — vault-encrypted metadata; WAV blobs in `songseal-messenger-blobs` IndexedDB.
- **History** — opt-in (`saveMessageHistory`, default **off**); plaintext exists only while the vault is unlocked.
- **Share** — Outbox uses Web Share API / Capacitor / Electron save paths (no relay).

## Inbox WAV attachment boundary (important)

Inbox (and outbox) **WAV attachments are not encrypted end-to-end as files**.

- The **carrier WAV** is stored in IndexedDB as the original audio bytes (playable, **0-byte delta** vs import) so lossless sealing and LSB payload integrity are preserved.
- The **hidden message** inside that WAV remains protected by the **song password** and steganography/crypto stack until the user explicitly decrypts.
- **Messenger metadata** (filename, import time, contact association, sealed/opened status) lives in the **vault-encrypted JSON**, not in plaintext `localStorage`.

See [THREAT_MODEL.md](../THREAT_MODEL.md) (Messenger section) for the full table.

## Rebase status

Rebased onto hardened `main` at **`58ffe02`** (post–PR #8 merge). PR #9 stays **Draft** until combined tests and independent Messenger review pass.

## Rollback

1. Close or abandon draft PR #9 without merging.
2. Delete branch `cursor/phase1-messenger-8e5f` locally and on origin.
3. Optional: delete IndexedDB `songseal-messenger-blobs`; restore vault from an encrypted backup export.

## Verification

```bash
npm test
npm run build
npm run build:electron
npm audit --omit=dev
```