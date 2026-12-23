import {
  drainVaultOperationQueue,
  runVaultOperationExclusive,
} from "./vault-lifecycle";
import {
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "./vault-persist-errors";
import { StorageFullError } from "./idb";
import { currentVaultLockGeneration } from "./vault-session";
import { saveVaultBlob, type VaultBlob } from "./vault";

export {
  isVaultPersistCommittedToStorage,
  isVaultPersistNotCommittedError,
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "./vault-persist-errors";

export { drainVaultOperationQueue } from "./vault-lifecycle";

/**
 * PBKDF2 seal and IndexedDB commit. Caller must hold `runVaultOperationExclusive` when
 * sequencing with restore/unlock/memory apply (use `runSerializedVaultPersist` for ordinary saves).
 */
export async function executeVaultSealAndCommit(
  expectedGeneration: number,
  seal: () => Promise<VaultBlob>,
): Promise<void> {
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
    throw new VaultStorageError(
      cause instanceof StorageFullError
        ? "Could not save the encrypted vault: this device's storage is full. Your last saved vault is unchanged. Free some space and try again."
        : undefined,
      { cause },
    );
  }
}

/**
 * Ordinary vault save: exclusive queue + snapshot → seal → IndexedDB.
 *
 * **Commit / lock ordering**
 * 1. Capture lock generation `G` when a persist starts.
 * 2. Enter the vault operation queue (no interleave with restore/unlock).
 * 3. Deep-snapshot vault plaintext inside `seal`, then await PBKDF2 + AES seal.
 * 4. Re-check `G` before and during IndexedDB write (`saveVaultBlob`).
 * 5. `lockVault()` bumps generation before wiping memory, so stale jobs fail without writing stale snapshots.
 */
/** @internal Ordinary save path when mutation + commit are not wrapped externally. */
export async function runSerializedVaultPersist(
  expectedGeneration: number,
  seal: () => Promise<VaultBlob>,
): Promise<void> {
  return runVaultOperationExclusive(() =>
    executeVaultSealAndCommit(expectedGeneration, seal),
  );
}

/** Persist a pre-sealed blob (use inside `runVaultOperationExclusive` or via `runSerializedVaultPersist`). */
export function enqueueVaultBlobWrite(
  expectedGeneration: number,
  blob: VaultBlob,
): Promise<void> {
  return executeVaultSealAndCommit(expectedGeneration, async () => blob);
}

/** @internal Test helper — wait until the vault operation queue is idle. */
export async function drainVaultWriteQueue(): Promise<void> {
  await drainVaultOperationQueue();
}