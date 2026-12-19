import { runVaultOperationExclusive } from "./vault-lifecycle";
import { VaultPersistNotCommittedError } from "./vault-persist-errors";
import { executeVaultSealAndCommit } from "./vault-persist";
import { sealVaultPayloadShape } from "./vault-payload";
import { assertVaultSessionActive, currentVaultLockGeneration } from "./vault-session";
import { sealVault, type VaultEntry } from "./vault";
import type { MessengerState } from "./messenger/types";

export type VaultCommitPayload = {
  masterPassphrase: string;
  entries: VaultEntry[];
  messenger: MessengerState;
};

/** Seal and write vault plaintext to IndexedDB (caller must hold the operation queue). */
export async function commitVaultPayloadToDisk(payload: VaultCommitPayload): Promise<void> {
  if (!payload.masterPassphrase) {
    throw new VaultPersistNotCommittedError(
      "Master passphrase is missing; changes were not saved to disk.",
    );
  }
  const generation = currentVaultLockGeneration();
  await executeVaultSealAndCommit(generation, async () =>
    sealVault(
      payload.masterPassphrase,
      sealVaultPayloadShape(payload.entries, payload.messenger),
    ),
  );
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