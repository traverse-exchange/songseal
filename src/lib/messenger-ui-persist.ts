import {
  isVaultPersistNotCommittedError,
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "./vault-persist-errors";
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

export async function persistMessengerChange(
  persistVault: () => Promise<void>,
  setStatus: (message: string, kind: "ok" | "error") => void,
  options: {
    vaultSession: number;
    successMessage: string;
    failureFallback?: string;
    rollback?: () => void;
    onSuccess?: () => void;
  },
): Promise<boolean> {
  try {
    await persistVault();
    options.onSuccess?.();
    setStatus(options.successMessage, "ok");
    return true;
  } catch (error) {
    runRollbackIfVaultSessionMatches(options.vaultSession, options.rollback);
    setStatus(formatPersistenceFailure(error, options.failureFallback), "error");
    return false;
  }
}

export { isVaultPersistNotCommittedError };