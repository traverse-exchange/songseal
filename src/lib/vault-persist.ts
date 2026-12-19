import {
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "./vault-persist-errors";
import { currentVaultLockGeneration } from "./vault-session";
import { saveVaultBlob, type VaultBlob } from "./vault";

export {
  isVaultPersistCommittedToStorage,
  isVaultPersistNotCommittedError,
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "./vault-persist-errors";

/** Serializes snapshot → seal (PBKDF2/AES) → IndexedDB commit end-to-end. */
let vaultSaveChain: Promise<void> = Promise.resolve();

/**
 * Serialize vault saves from payload snapshot through PBKDF2 sealing and IndexedDB commit.
 *
 * **Commit / lock ordering**
 * 1. Capture lock generation `G` when a persist starts.
 * 2. Enter the save queue (only one save runs seal + DB at a time).
 * 3. Deep-snapshot vault plaintext inside `seal`, then await PBKDF2 + AES seal.
 * 4. Re-check `G` before and during IndexedDB write (`saveVaultBlob`).
 * 5. `lockVault()` bumps generation before wiping memory, so stale jobs fail without writing stale snapshots.
 */
export async function runSerializedVaultPersist(
  expectedGeneration: number,
  seal: () => Promise<VaultBlob>,
): Promise<void> {
  const run = async (): Promise<void> => {
    if (expectedGeneration !== currentVaultLockGeneration()) {
      throw new VaultPersistNotCommittedError();
    }
    const blob = await seal();
    if (expectedGeneration !== currentVaultLockGeneration()) {
      throw new VaultPersistNotCommittedError();
    }
    try {
      await saveVaultBlob(blob, { expectedGeneration });
    } catch (cause) {
      if (
        cause instanceof VaultPersistNotCommittedError ||
        cause instanceof VaultPersistCommittedButSessionEndedError
      ) {
        throw cause;
      }
      throw new VaultStorageError(undefined, { cause });
    }
  };
  const next = vaultSaveChain.then(run, run);
  vaultSaveChain = next.catch(() => {});
  return next;
}

/** Persist a pre-sealed blob (still serialized with the full save queue). */
export function enqueueVaultBlobWrite(
  expectedGeneration: number,
  blob: VaultBlob,
): Promise<void> {
  return runSerializedVaultPersist(expectedGeneration, async () => blob);
}

/** @internal Test helper — wait until the end-to-end save queue is idle. */
export async function drainVaultWriteQueue(): Promise<void> {
  await vaultSaveChain;
}