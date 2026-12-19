import { VaultPersistNotCommittedError, VaultStorageError } from "./vault-persist-errors";
import { currentVaultLockGeneration } from "./vault-session";
import { saveVaultBlob, type VaultBlob } from "./vault";

export {
  isVaultPersistNotCommittedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "./vault-persist-errors";

let writeChain: Promise<void> = Promise.resolve();

/**
 * Serialize vault IndexedDB writes and refuse commits from a stale vault-lock generation.
 *
 * **Commit / lock ordering**
 * 1. Capture lock generation `G` when a persist starts (`persistVault` / `persistInitialVaultBlob`).
 * 2. Deep-snapshot vault plaintext, then await PBKDF2 + AES seal (mutable UI memory may change or clear on lock).
 * 3. Re-check `G` before entering the write queue.
 * 4. Each queued job re-checks `G`, then opens IndexedDB (`songseal-vault`).
 * 5. Immediately before `put`, re-check `G` and abort the transaction if the vault locked (generation bumped).
 * 6. `lockVault()` bumps generation before wiping in-memory secrets, so stale jobs fail at step 3, 4, or 5 — never overwriting on disk with an empty post-lock snapshot.
 */
export function enqueueVaultBlobWrite(
  expectedGeneration: number,
  blob: VaultBlob,
): Promise<void> {
  const run = async (): Promise<void> => {
    if (expectedGeneration !== currentVaultLockGeneration()) {
      throw new VaultPersistNotCommittedError();
    }
    try {
      await saveVaultBlob(blob, { expectedGeneration });
    } catch (cause) {
      if (cause instanceof VaultPersistNotCommittedError) {
        throw cause;
      }
      throw new VaultStorageError(undefined, { cause });
    }
  };
  const next = writeChain.then(run, run);
  writeChain = next.catch(() => {});
  return next;
}

/** @internal Test helper — wait until the write queue is idle. */
export async function drainVaultWriteQueue(): Promise<void> {
  await writeChain;
}