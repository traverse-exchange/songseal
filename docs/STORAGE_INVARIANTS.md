# Storage and session invariants

What must stay true of the vault, the songs and the open session, whatever is interrupted, and what supports each claim. It describes the app as built. [Restoring an encrypted backup with audio](#backups-with-audio) is not in the app and is kept apart.

## How it is checked

| Method | What it does | What it can show |
| --- | --- | --- |
| [Model](../tests/model/storage-model.ts) | Follows every order of events in a simplified copy of the rules | No order breaks an invariant, for any number of events, within the sizes below |
| [Comparison with the app](../tests/model/storage-conformance.test.ts) | Presses the real buttons of `main.ts` and checks that the model allows each result | The model matches the code in the cases tried |
| [Fault tests](../tests/messenger-storage-faults.test.ts) | Fails or kills each write of an import, delete and restore | Those cases, with real audio bytes |

None of this is a mathematical proof about the app. The model is checked completely. Its match with the code is tested, not proven.

## State

- **Disk:** the vault record, and the stored audio by mailbox and id. They are separate databases, so no single write covers both.
- **Memory:** the open vault, or nothing. It holds each song as listed, listed without audio, or set aside as `deleted`, `replaced` or `unlisted`.
- **Session:** a number that rises at every lock and every finished restore. Work remembers the number it began with.
- **Queue:** one operation at a time in each window.
- **Claim:** at most one window has the vault.

## Transitions

Each step ends where the app waits. The vault can lock, the app can die, or another operation can be asked for between any two steps.

| Operation | Steps | If it stops partway |
| --- | --- | --- |
| Create | Claim, check that no vault exists, save, open | No vault, or an empty one |
| Unlock | Claim, read and decrypt, list audio, remove audio noted as `deleted`, open | Still locked. The next unlock continues |
| Lock | Raise the session number, empty memory, release the claim when the queue is empty | Cannot stop partway |
| Change the vault | Change memory, save | Memory goes back, disk is unchanged |
| Add a song | Store audio under a new id, list it, save | The new audio is removed, or set aside at the next unlock |
| Delete a song | Replace its row with a `deleted` note, save, remove audio, drop the note | The next unlock removes the audio |
| Restore a vault backup | Decrypt, confirm, set aside unlisted songs, save, replace memory, check songs, raise the session number | The old vault, or the restored one |
| Check songs | Compare the list with stored audio. Mark rows without audio, set unlisted audio aside | Nothing is lost, and the next check gives the same result |

## Invariants

| | Invariant | Enforced by |
| --- | --- | --- |
| S1 | Stored audio is removed only if a saved vault notes it as deleted by the person, or if it belongs to an import that was never saved | `reconcileMessengerAttachments`, `persistMessengerChange` |
| S2 | After any interruption, the next unlock lists or sets aside all other stored audio | `reconcileMessengerAttachments` |
| S3 | A save never forgets a song whose audio is stored, unless the person deleted it | `setAsideAfterRestore`, `removeMetadata` |
| S4 | Stored audio is never overwritten | `putMessengerBlob` uses `add` with a new random id |
| S5 | A row whose audio is known to be missing says so, and is kept | `reconcileMessengerAttachments` |
| S6 | Checking the songs twice gives the same result as once | `reconcileMessengerAttachments` |
| V1 | When nothing is running, the open vault and the saved one have the same rows and records | `runVaultOperationExclusive`, rollbacks |
| V2 | An operation that reports failure while the vault stays open has changed neither | `persistMessengerChange`, `importVault` |
| V3 | The vault opens only with the passphrase that opened or created it | `vaultMaster` in `main.ts` |
| V4 | A save never overwrites a change it did not know about | Queue and claim |
| V5 | Adding something never takes the backup past 8 MiB, or past its saved size if that is larger. Backups up to 64 MiB can be imported with the same passphrase, unless this device's set-aside songs take the result past that. Exporting a larger one says so | `assertVaultMayBeSaved`, `assertRestoredVaultSize` |
| L1 | After a lock, work begun before it writes nothing new to the vault, and memory stays empty. A write already handed to storage may still finish | `assertVaultSessionActive`, `saveVaultBlob` |
| L2 | Work begun before a restore is not saved in the restored vault | `bumpVaultLockGeneration` in `importVault` |
| L3 | At most one window has the vault open | `claimVaultForThisWindow` |

## Results

`npm test` checks the first three rows. `MODEL_FULL=1 npx vitest run tests/model/storage-model.test.ts` adds the last two, and needs about five minutes and a larger heap (`NODE_OPTIONS=--max-old-space-size=13000`).

| Model | States | Events | Broken invariants |
| --- | ---: | ---: | ---: |
| 1 song, 1 window, overlapping work, older vaults | 106,635 | 427,558 | 0 |
| 2 songs, 1 window, one operation at a time, older vaults | 159,928 | 617,005 | 0 |
| 1 song, 2 windows, one operation at a time in each | 30,250 | 214,570 | 0 |
| 1 song, 2 windows, overlapping work, older vaults | 768,625 | 6,185,432 | 0 |
| 2 songs, 1 window, overlapping work | 3,344,928 | 13,453,114 | 0 |

Every run ended because no event led to a new state, so the result covers any number of events. Restores use every possible backup of that size, not only ones the app could have made. "Older vaults" means that the device may also go back to any older vault while the app is closed. All rows but the first and third leave out changes to records, to keep the number of states manageable.

The checks can fail. Switching off any one of the 11 rules in `Rules` breaks an invariant, and the tests require that. The comparison was also run against 12 deliberately broken versions of the app, and it noticed all 12.

### Defects this work found or confirmed

All three were in commit `4db0792`. The comparison needs their fixes to pass.

| Invariant | What happened |
| --- | --- |
| V3 | Text typed in the passphrase box during an unlock became the passphrase at the next save. The real one stopped working |
| V1, V2 | Choosing a second backup while the first was being saved left the old vault open over the restored one |
| V1, V2 | A recovered message whose history save failed stayed in memory and was stored by the next save |

## What the model leaves out

- **More than two songs or two windows.** Songs affect each other only through the limits on number and size, which are not modelled. [`security-checks.test.ts`](../tests/security-checks.test.ts) covers the limits.
- **Details of a record.** Passwords, contacts and messages are one value that is either changed or not. Links between records, file names and dates are not modelled. The comparison does check sizes and the exact audio bytes.
- **A song that is both listed and set aside.** The app never writes one. The comparison fails if it sees one.
- **Some routes in the comparison.** It uses one window, and doesn't seal songs into the Outbox or make listing fail. The model covers two windows and failed listing, and [`vault-window-claim.test.ts`](../tests/vault-window-claim.test.ts) covers the claim.

## What must be true of the device

These are assumptions. The tests use a simulated IndexedDB and cannot confirm them.

1. An IndexedDB transaction is saved completely or not at all.
2. A completed `strict` transaction survives a power cut. If it doesn't, a song can lose its audio or its name. Audio that survives is still found, unless the vault that survives notes it as deleted.
3. The browser grants the `songseal-vault-open` lock to one window at a time, and drops it when that window dies.
4. Nothing else changes or clears the app's storage. If the system clears it, rows are marked as missing, but the audio is gone.
5. New 96-bit random ids do not repeat.

## Known limits

- Pressing **Create vault** twice with different text creates the vault with the first text and then says that a vault already exists. The vault is empty, so nothing is lost.
- If the audio can't be listed, rows without audio are not marked until a later unlock can list it.
- On a full disk, deleting can fail until some space is freed.

## Why not TLA+, Alloy or Coq

The questions here are about the order of a few steps on a small state, which a complete search answers. TLA+ and Alloy would give the same kind of bounded result, but in a second language that could not be compared directly with the app. This model is TypeScript, runs in `npm test`, and decides what the comparison accepts. Coq would be worth its cost for a proof about any number of songs. That would still be a proof about a model, so the link to the code would remain the weak point.

## Backups with audio

The encrypted backup format is a draft and no app code exists for it. Its restore, going back and recovery steps have their own model with the draft specification. When it is built, these must hold as well:

| | Invariant |
| --- | --- |
| R1 | An interrupted restore leaves the old vault or the restored one, never a mixture. If a power cut loses songs that were already stored, the restored vault names the missing ones |
| R2 | Recovery removes only audio that the unfinished restore stored itself |
| R3 | Adding the same backup again adds no items, so repeating it cannot create endless duplicates |
| R4 | A failed restore leaves the previous restore point alone |
| R5 | Going back itself removes no audio, and going back twice returns to the same rows, passwords, contacts and messages. The set-aside list may differ |
| R6 | A restore commits only if the vault, the restore point and its own journal are still the ones it planned with, and that journal is still `prepared` |

S1 changes then: audio from an unfinished restore may also be removed. The model and this page must be updated in the same pull request as the feature.
