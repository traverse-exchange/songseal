# Phase 1 — Songseal Messenger (local layer)

**Isolation:** This workstream does not modify `src/lib/crypto.ts`, `src/lib/stego.ts`, `src/lib/prng.ts`, `src/lib/wav.ts`, Web Workers, or format fixtures. Messenger features sit above the existing vault and IndexedDB storage.

## What shipped

- **Contacts** — encrypted in the vault blob (`VaultPayload.messenger.contacts`).
- **Inbox / Outbox** — vault-encrypted metadata; WAV blobs in `songseal-messenger-blobs` IndexedDB (carrier audio is **not** vault-encrypted).
- **History** — opt-in (`saveMessageHistory`, default **off**); plaintext exists only while the vault is unlocked.
- **Share** — Outbox uses Web Share API / Capacitor / Electron save paths (no relay).

## Rollback

1. Close or abandon this draft PR without merging.
2. Delete branch `cursor/phase1-messenger-8e5f` locally and on origin.
3. Optional: in browser devtools, delete IndexedDB databases `songseal-messenger-blobs` and (if you created messenger data) re-import an older vault backup without `messenger` fields — legacy vault arrays still unlock as before.

## Merge policy

**Do not merge until [PR #8](https://github.com/traverse-exchange/songseal/pull/8) lands and is reassessed.** Rebase this branch onto hardened `main` and re-run:

```bash
npm test
npm run build
npm run build:electron
```