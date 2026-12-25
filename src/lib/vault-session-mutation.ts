import { runVaultOperationExclusive } from "./vault-lifecycle";
import { VaultPersistNotCommittedError } from "./vault-persist-errors";
import { executeVaultSealAndCommit } from "./vault-persist";
import { sealVaultPayloadShape } from "./vault-payload";
import { assertVaultSessionActive, currentVaultLockGeneration } from "./vault-session";
import { loadVaultBlob, sealVault, serializeVaultBackup, type VaultEntry } from "./vault";
import { assertVaultMayBeSaved } from "./messenger/limits";
import type { MessengerState } from "./messenger/types";

export type VaultCommitPayload = {
  masterPassphrase: string;
  entries: VaultEntry[];
  messenger: MessengerState;
};

export type VaultCommitOptions = {
  /**
   * For deleting, and for changes that only flip or move something. These are always saved, or a vault
   * that is too large could never be made smaller.
   */
  addsNothing?: boolean;
};

/** Seal and write vault plaintext to IndexedDB (caller must hold the operation queue). */
export async function commitVaultPayloadToDisk(
  payload: VaultCommitPayload,
  { addsNothing = false }: VaultCommitOptions = {},
): Promise<void> {
  if (!payload.masterPassphrase) {
    throw new VaultPersistNotCommittedError(
      "Master passphrase is missing; changes were not saved to disk.",
    );
  }
  const generation = currentVaultLockGeneration();
  await executeVaultSealAndCommit(generation, async () => {
    const sealed = await sealVault(
      payload.masterPassphrase,
      sealVaultPayloadShape(payload.entries, payload.messenger),
    );
    if (!addsNothing) {
      const saved = await loadVaultBlob();
      // Locking clears memory, so a caller must not take this for a refusal it can recover from.
      if (generation !== currentVaultLockGeneration()) throw new VaultPersistNotCommittedError();
      assertVaultMayBeSaved(serializeVaultBackup(sealed).length, saved ? serializeVaultBackup(saved).length : 0);
    }
    return sealed;
  });
}

/**
 * Run a vault or Messenger mutation atomically: session check → in-memory change → disk commit,
 * serialized with restore/unlock/create via `runVaultOperationExclusive`.
 */
export async function runVaultSessionMutation(
  vaultSession: number,
  operation: () => Promise<void>,
): Promise<void> {
  await runVaultOperationExclusive(async () => {
    assertVaultSessionActive(vaultSession);
    await operation();
  });
}