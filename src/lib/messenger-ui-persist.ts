import {
  isVaultPersistNotCommittedError,
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "./vault-persist-errors";
import { runVaultSessionMutation } from "./vault-session-mutation";
import { runRollbackIfVaultSessionMatches } from "./vault-session-rollback";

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

export async function persistMessengerChange(options: {
  vaultSession: number;
  mutateAndCommit: () => Promise<void>;
  setStatus: (message: string, kind: "ok" | "error") => void;
  successMessage: string;
  failureFallback?: string;
  rollback?: () => void;
  onSuccess?: () => void;
}): Promise<boolean> {
  try {
    await runVaultSessionMutation(options.vaultSession, options.mutateAndCommit);
    options.onSuccess?.();
    options.setStatus(options.successMessage, "ok");
    return true;
  } catch (error) {
    runRollbackIfVaultSessionMatches(options.vaultSession, options.rollback);
    options.setStatus(formatPersistenceFailure(error, options.failureFallback), "error");
    return false;
  }
}

export { isVaultPersistNotCommittedError };