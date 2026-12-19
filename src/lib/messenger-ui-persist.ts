import {
  isVaultPersistNotCommittedError,
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "./vault-persist-errors";
import { runVaultSessionMutation } from "./vault-session-mutation";
import {
  runRollbackIfVaultSessionMatches,
  shouldRevertMemoryAfterMutationFailure,
} from "./vault-session-rollback";

export function formatPersistenceFailure(
  error: unknown,
  fallback = "Could not save changes to local storage.",
): string {
  if (
    error instanceof VaultPersistNotCommittedError ||
    error instanceof VaultPersistCommittedButSessionEndedError ||
    error instanceof VaultStorageError
  ) {
    return error.message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

export type MessengerPersistOutcome =
  | { saved: true }
  | { saved: false; error: unknown };

export async function persistMessengerChange(options: {
  vaultSession: number;
  mutateAndCommit: (ctx: {
    registerMemoryRollback: (rollback: () => void) => void;
  }) => Promise<void>;
  setStatus: (message: string, kind: "ok" | "error") => void;
  successMessage: string;
  failureFallback?: string;
  onSuccess?: () => void;
}): Promise<MessengerPersistOutcome> {
  let memoryRollback: (() => void) | undefined;
  try {
    await runVaultSessionMutation(options.vaultSession, async () => {
      await options.mutateAndCommit({
        registerMemoryRollback: (rollback) => {
          memoryRollback = rollback;
        },
      });
    });
    options.onSuccess?.();
    options.setStatus(options.successMessage, "ok");
    return { saved: true };
  } catch (error) {
    if (shouldRevertMemoryAfterMutationFailure(error)) {
      runRollbackIfVaultSessionMatches(options.vaultSession, memoryRollback);
    }
    options.setStatus(formatPersistenceFailure(error, options.failureFallback), "error");
    return { saved: false, error };
  }
}

export { isVaultPersistNotCommittedError, shouldRevertMemoryAfterMutationFailure };