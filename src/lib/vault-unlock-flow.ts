import { reconcileMessengerAttachments } from "./messenger/reconcile";
import type { MessengerState } from "./messenger/types";
import { assertVaultBlobKdfParameters } from "./vault-kdf";
import { enqueueVaultBlobWrite, VaultPersistNotCommittedError } from "./vault-persist";
import { sealVaultPayloadShape } from "./vault-payload";
import { assertVaultSessionActive, currentVaultLockGeneration } from "./vault-session";
import type { VaultBlob, VaultEntry } from "./vault";
import { loadVaultBlob, openVault, sealVault } from "./vault";
import { assertVaultBackupImportSize } from "./messenger/limits";

export type VaultMemorySnapshot = {
  entries: VaultEntry[];
  messenger: MessengerState;
};

/**
 * Commit/lock ordering for brand-new vault creation (see vault-persist.ts).
 * Does not require the UI "vault unlocked" flag — caller must only use while disk has no vault yet.
 */
export async function persistInitialVaultBlob(
  masterPassphrase: string,
  entries: VaultEntry[],
  messenger: MessengerState,
): Promise<void> {
  const generation = currentVaultLockGeneration();
  const payload = sealVaultPayloadShape(entries, messenger);
  const blob = await sealVault(masterPassphrase, payload);
  if (generation !== currentVaultLockGeneration()) {
    throw new VaultPersistNotCommittedError();
  }
  await enqueueVaultBlobWrite(generation, blob);
}

export async function createNewVaultOnDevice(
  masterPassphrase: string,
  emptyMessenger: MessengerState,
): Promise<void> {
  const existing = await loadVaultBlob();
  if (existing) {
    throw new Error("A vault already exists on this device. Unlock it instead.");
  }
  await persistInitialVaultBlob(masterPassphrase, [], emptyMessenger);
}

export async function restoreVaultBackupFromFile(options: {
  masterPassphrase: string;
  backupJson: VaultBlob;
  fileSizeBytes: number;
  vaultSession: number;
  readMemory: () => VaultMemorySnapshot;
  applyMemory: (snapshot: VaultMemorySnapshot) => void;
}): Promise<void> {
  assertVaultBackupImportSize(options.fileSizeBytes);
  assertVaultBlobKdfParameters(options.backupJson);
  const payload = await openVault(options.masterPassphrase, options.backupJson);
  assertVaultSessionActive(options.vaultSession);
  const generation = currentVaultLockGeneration();
  const blob = await sealVault(
    options.masterPassphrase,
    sealVaultPayloadShape(payload.entries, payload.messenger),
  );
  if (generation !== currentVaultLockGeneration()) {
    throw new VaultPersistNotCommittedError();
  }
  await enqueueVaultBlobWrite(generation, blob);
  options.applyMemory({
    entries: payload.entries,
    messenger: payload.messenger,
  });
  await reconcileMessengerAttachments(
    options.readMemory().messenger,
  );
}

export async function unlockExistingVaultFromDisk(
  masterPassphrase: string,
  applyMemory: (snapshot: VaultMemorySnapshot) => void,
): Promise<VaultMemorySnapshot> {
  const existing = await loadVaultBlob();
  if (!existing) {
    throw new Error("No vault found yet. Create one with a master passphrase.");
  }
  const payload = await openVault(masterPassphrase, existing);
  const snapshot: VaultMemorySnapshot = {
    entries: payload.entries,
    messenger: payload.messenger,
  };
  applyMemory(snapshot);
  await reconcileMessengerAttachments(snapshot.messenger);
  return snapshot;
}