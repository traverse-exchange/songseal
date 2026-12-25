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
| Combined inbox + outbox attachment bytes | 4 GiB, set-aside songs included (`MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES`) |
| Inbox / outbox item count | 200 each |
| Contacts | 200 |
| Opt-in history entries | 500 |
| Vault backup JSON, when adding something | 8 MiB (`MAX_VAULT_BACKUP_BYTES`) |
| Vault backup JSON import | 64 MiB (`MAX_VAULT_BACKUP_IMPORT_BYTES`) |
| Free space kept for the vault | 16 MiB, when the browser reports free space |
| Vault inner JSON `schemaVersion` | `2` or `3` (see below) |

### Storage and recovery

Songs and the vault are in separate databases, so the single vault save is the commit point:

- **Import:** the audio is stored first, under a new id that can never replace stored audio, and then the vault is saved. A crash in between leaves audio the vault does not list.
- **Delete:** the vault is saved without the row and with a `deleted` note, and then the audio is removed. A crash in between is finished at the next unlock.
- **Restore:** the same save that replaces the rows records every current song the backup does not list. No audio is removed. `deleted` notes in the backup are ignored.

On **vault unlock**, reconciliation removes only audio with a `deleted` note. Audio nobody listed is set aside, and rows without audio are kept and marked. It reads keys, not audio, except to measure a song of unknown size. If the audio cannot be listed, nothing is changed and the vault still opens.

`messenger.setAside` holds the notes: `{ kind, reason, at, item }`, where `reason` is `deleted`, `replaced` or `unlisted` and `item` is the original row. The user can put songs back or delete them under **Song storage** on the Password Vault tab. New rows also store the `sha256` of the exact WAV bytes. It is compared before an outbox song is shared, and when an inbox song does not decrypt. A mismatch only warns: the audio is kept and the vault opens as usual.

Browser storage estimates are only a hint. Chromium can report far more free space than there is, and reports a full disk by aborting the transaction **without** an `error` event, so `src/lib/idb.ts` waits for `abort`. Writes ask for `strict` durability.

### Vault inner payload versioning

The plaintext inside the vault ciphertext is JSON (`VaultPayload`):

| `schemaVersion` | Meaning |
|-----------------|--------|
| *(absent)* or **1** | Legacy: array-only vault entries, or early messenger objects without an explicit version field. |
| **3** | As 2, plus set-aside songs. Written only when there are any, because builds that know only version 2 would delete their audio. Those builds ask for an update instead. Exported backups follow the same rule. |
| **2** | Current: `{ schemaVersion, entries, messenger }` written on every seal. |

**Upgrade:** Opening an older vault parses legacy shapes via `parseVaultPayload` and re-seals with `schemaVersion: 2` or `3` on the next persist.

**Rollback:** Restore a pre–Phase 1 encrypted vault backup export, or abandon PR #9 without merging (see Rollback below). Newer `schemaVersion` values from a future app release require an app update.

**Persist safety:** Vault restore, unlock, create, and UI mutations share one operation queue (`runVaultOperationExclusive`). Password and Messenger changes run via `runVaultSessionMutation` / `persistMessengerChange` so in-memory updates and IndexedDB commits happen inside the queue (after an in-flight restore finishes, not before it starts). Vault import holds the queue for file read + restore core. It begins its lifecycle slot only when its turn comes, so choosing another backup cannot leave the open vault different from the one just saved. End-to-end saves still run snapshot → PBKDF2 seal → IndexedDB commit so concurrent saves cannot commit out-of-order KDF results. `sealVault` snapshots payload before PBKDF2; writes are gated on the vault **lock generation** (re-checked after IndexedDB `open()`, before `put`, and on transaction `complete`). A generation mismatch **before commit** aborts the transaction and leaves the previous ciphertext unchanged (`VaultPersistNotCommittedError`). A mismatch **after commit** reports that storage **did** update while the session locked (`VaultPersistCommittedButSessionEndedError`). Unlock/create/restore run inside `runVaultLifecycleExclusive` with a monotonic lifecycle slot; decrypted memory and unlocked UI apply only after `assertVaultLifecycleMayApplyMemory`. First-time vault creation uses `persistInitialVaultBlob`. Backup import commits the encrypted vault before reconciliation; reconcile runs only after successful memory commit guards.

**Accented passphrases:** Unlocking and importing a backup try the master passphrase as typed and, if that is wrong, with its accents composed (NFC) and decomposed (NFD). Later saves keep the form that opened the vault. How keys are derived and how vaults are stored is unchanged.

**Backup size:** a change that would take the vault's backup past 8 MiB is refused, and the saved vault stays as it was. The limit never blocks deleting. If a decrypted message does not fit in history, it is shown but not kept. Builds from before this limit could save larger vaults: those still open, can be changed if they do not grow, and can be restored up to 64 MiB. Above that, exporting still writes the file and warns that it cannot be imported. Nothing is ever shortened or deleted to make a vault fit.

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