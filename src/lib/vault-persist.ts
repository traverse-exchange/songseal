import { currentVaultLockGeneration } from "./vault-session";
import { saveVaultBlob, type VaultBlob } from "./vault";

let writeChain: Promise<void> = Promise.resolve();

export function vaultPersistRejectedError(
  message = "Vault persist rejected: session ended or stale write.",
): DOMException {
  return new DOMException(message, "AbortError");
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
      throw vaultPersistRejectedError();
    }
    await saveVaultBlob(blob);
  };
  const next = writeChain.then(run, run);
  writeChain = next.catch(() => {});
  return next;
}

/** @internal Test helper — wait until the write queue is idle. */
export async function drainVaultWriteQueue(): Promise<void> {
  await writeChain;
}