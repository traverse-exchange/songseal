import { currentVaultLockGeneration } from "./vault-session";
import { saveVaultBlob, type VaultBlob } from "./vault";

let writeChain: Promise<void> = Promise.resolve();

/** Persist was aborted (vault locked / stale session). On-disk vault must remain unchanged. */
export class VaultPersistNotCommittedError extends Error {
  constructor(
    message = "Vault was locked before the save finished. Your encrypted vault on disk is unchanged.",
  ) {
    super(message);
    this.name = "VaultPersistNotCommittedError";
  }
}

/** IndexedDB or other storage backend failed while saving the vault blob. */
export class VaultStorageError extends Error {
  constructor(
    message = "Could not save the encrypted vault to local storage. Check browser storage settings and try again.",
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "VaultStorageError";
  }
}

export function isVaultPersistNotCommittedError(error: unknown): boolean {
  return error instanceof VaultPersistNotCommittedError;
}

/**
 * Serialize vault IndexedDB writes and refuse commits from a stale vault-lock generation.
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
      await saveVaultBlob(blob);
    } catch (cause) {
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