import { VaultPersistCommittedButSessionEndedError } from "./vault-persist-errors";
import { currentVaultLockGeneration } from "./vault-session";

/**
 * Run an in-memory rollback only when the vault lock generation is unchanged
 * (vault not locked and not advanced to a new session since the mutation started).
 */
export function runRollbackIfVaultSessionMatches(
  capturedGeneration: number,
  rollback?: () => void,
): void {
  if (!rollback) return;
  if (capturedGeneration !== currentVaultLockGeneration()) {
    return;
  }
  rollback();
}

/** Do not undo RAM state when the vault blob on disk already committed (session ended after commit). */
export function shouldRevertMemoryAfterMutationFailure(error: unknown): boolean {
  return !(error instanceof VaultPersistCommittedButSessionEndedError);
}