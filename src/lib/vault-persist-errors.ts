/** Persist was aborted (vault locked / stale session). On-disk vault must remain unchanged. */
export class VaultPersistNotCommittedError extends Error {
  constructor(
    message = "Vault was locked before the save finished. Your encrypted vault on disk is unchanged.",
  ) {
    super(message);
    this.name = "VaultPersistNotCommittedError";
  }
}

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