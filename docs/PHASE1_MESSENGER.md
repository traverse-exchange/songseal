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

## Security caveats (must read)

1. **WAV attachments are not encrypted end-to-end.** Carrier audio is stored as raw bytes in IndexedDB. The hidden steganographic payload and vault metadata are protected separately.
2. **Shared passwords do not prove sender identity.** Anyone with the shared secret can seal or read a message offline; matching passwords only shows knowledge of the secret.

## Resource limits (aligned with `main`)

| Resource | Limit |
|----------|--------|
| Single inbox/outbox WAV | 200 MiB (`MAX_MEMORY_BITMAP_BYTES`) |
| Combined inbox + outbox attachment bytes | `200 × 200 MiB` aggregate cap (`MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES`) |
| Inbox / outbox item count | 200 each |
| Contacts | 200 |
| Opt-in history entries | 500 |
| Vault backup JSON import | 8 MiB |
| Vault inner JSON `schemaVersion` | `2` (see below) |

Deleting an inbox/outbox row removes the IndexedDB blob **before** vault metadata is dropped. On **vault unlock**, Messenger runs **attachment reconciliation**: orphaned IndexedDB WAV blobs (no metadata) are deleted, and metadata rows whose blob is missing after a crash are dropped.

### Vault inner payload versioning

The plaintext inside the vault ciphertext is JSON (`VaultPayload`):

| `schemaVersion` | Meaning |
|-----------------|--------|
| *(absent)* or **1** | Legacy: array-only vault entries, or early messenger objects without an explicit version field. |
| **2** | Current: `{ schemaVersion, entries, messenger }` written on every seal. |

**Upgrade:** Opening an older vault parses legacy shapes via `parseVaultPayload` and re-seals with `schemaVersion: 2` on the next persist.

**Rollback:** Restore a pre–Phase 1 encrypted vault backup export, or abandon PR #9 without merging (see Rollback below). Newer `schemaVersion` values from a future app release require an app update.

**Persist safety:** Vault restore, unlock, create, and UI mutations share one operation queue (`runVaultOperationExclusive`). Password and Messenger changes run via `runVaultSessionMutation` / `persistMessengerChange` so in-memory updates and IndexedDB commits happen inside the queue (after an in-flight restore finishes, not before it starts). Vault import holds the queue for file read + restore core. End-to-end saves still run snapshot → PBKDF2 seal → IndexedDB commit so concurrent saves cannot commit out-of-order KDF results. `sealVault` snapshots payload before PBKDF2; writes are gated on the vault **lock generation** (re-checked after IndexedDB `open()`, before `put`, and on transaction `complete`). A generation mismatch **before commit** aborts the transaction and leaves the previous ciphertext unchanged (`VaultPersistNotCommittedError`). A mismatch **after commit** reports that storage **did** update while the session locked (`VaultPersistCommittedButSessionEndedError`). Unlock/create/restore run inside `runVaultLifecycleExclusive` with a monotonic lifecycle slot; decrypted memory and unlocked UI apply only after `assertVaultLifecycleMayApplyMemory`. First-time vault creation uses `persistInitialVaultBlob`. Backup import commits the encrypted vault before reconciliation; reconcile runs only after successful memory commit guards.

**Restore validation:** `saveMessageHistory` must be JSON boolean `true` (string `"false"` is treated as off). Restored messenger metadata is checked against the limits table; vault backup KDF iteration counts are validated **before** PBKDF2 runs.

## Rebase status

Rebased onto branded `main` (official assets, format **v4** default). PR #9 stays **Draft** until combined tests, persistence fixes, and independent Messenger review pass. Pre-release checklist: **[PUBLIC_BETA_PRERELEASE.md](./PUBLIC_BETA_PRERELEASE.md)**.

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