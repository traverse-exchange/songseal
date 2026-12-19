import {
  isVaultPersistNotCommittedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "./vault-persist";

export function formatPersistenceFailure(
  error: unknown,
  fallback = "Could not save changes to local storage.",
): string {
  if (error instanceof VaultPersistNotCommittedError || error instanceof VaultStorageError) {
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
    options.rollback?.();
    setStatus(formatPersistenceFailure(error, options.failureFallback), "error");
    return false;
  }
}

export { isVaultPersistNotCommittedError };