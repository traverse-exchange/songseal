/** IndexedDB write aborted before commit; previous encrypted vault on disk is unchanged. */
export class VaultPersistNotCommittedError extends Error {
  constructor(
    message = "Vault was locked before the save finished. Your encrypted vault on disk is unchanged.",
  ) {
    super(message);
    this.name = "VaultPersistNotCommittedError";
  }
}

/**
 * IndexedDB transaction committed, but the vault locked (or session ended) before the app
 * finished applying in-memory state. Storage holds the new ciphertext; plaintext stays locked in RAM.
 */
export class VaultPersistCommittedButSessionEndedError extends Error {
  constructor(
    message = "The encrypted vault was saved to local storage, but the vault locked before the operation finished. Unlock again to load the saved vault.",
  ) {
    super(message);
    this.name = "VaultPersistCommittedButSessionEndedError";
  }
}

/** The change would make the vault's backup too large, so nothing was saved. */
export class VaultTooLargeError extends VaultPersistNotCommittedError {
  constructor(message: string) {
    super(message);
    this.name = "VaultTooLargeError";
  }
}

export class VaultStorageError extends Error {
  constructor(
    message = "Could not save the encrypted vault, so your last saved vault is unchanged. This device may be full. Free some space, restart Songseal and try again.",
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "VaultStorageError";
  }
}

export function isVaultPersistCommittedToStorage(error: unknown): error is VaultPersistCommittedButSessionEndedError {
  return error instanceof VaultPersistCommittedButSessionEndedError;
}

/** Persist did not complete successfully for the active unlock session (aborted or post-commit lock). */
export function isVaultPersistNotCommittedError(error: unknown): boolean {
  return (
    error instanceof VaultPersistNotCommittedError ||
    error instanceof VaultPersistCommittedButSessionEndedError
  );
}