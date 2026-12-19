import { reconcileMessengerAttachments } from "./messenger/reconcile";
import type { MessengerState } from "./messenger/types";
import { assertVaultBlobKdfParameters } from "./vault-kdf";
import {
  assertVaultLifecycleMayApplyMemory,
  type VaultLifecycleTicket,
} from "./vault-lifecycle";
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
  lifecycle?: VaultLifecycleTicket,
): Promise<void> {
  const generation = currentVaultLockGeneration();
  const payload = sealVaultPayloadShape(entries, messenger);
  const blob = await sealVault(masterPassphrase, payload);
  if (generation !== currentVaultLockGeneration()) {
    throw new VaultPersistNotCommittedError();
  }
  await enqueueVaultBlobWrite(generation, blob);
  if (lifecycle) {
    assertVaultLifecycleMayApplyMemory(lifecycle);
  }
}

export async function createNewVaultOnDevice(
  masterPassphrase: string,
  emptyMessenger: MessengerState,
  lifecycle?: VaultLifecycleTicket,
): Promise<void> {
  const existing = await loadVaultBlob();
  if (existing) {
    throw new Error("A vault already exists on this device. Unlock it instead.");
  }
  await persistInitialVaultBlob(masterPassphrase, [], emptyMessenger, lifecycle);
}

export async function restoreVaultBackupFromFile(options: {
  masterPassphrase: string;
  backupJson: VaultBlob;
  fileSizeBytes: number;
  lifecycle: VaultLifecycleTicket;
  readMemory: () => VaultMemorySnapshot;
  applyMemory: (snapshot: VaultMemorySnapshot) => void;
}): Promise<void> {
  assertVaultBackupImportSize(options.fileSizeBytes);
  assertVaultBlobKdfParameters(options.backupJson);
  const payload = await openVault(options.masterPassphrase, options.backupJson);
  assertVaultSessionActive(options.lifecycle.vaultSession);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  const generation = currentVaultLockGeneration();
  const blob = await sealVault(
    options.masterPassphrase,
    sealVaultPayloadShape(payload.entries, payload.messenger),
  );
  if (generation !== currentVaultLockGeneration()) {
    throw new VaultPersistNotCommittedError();
  }
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  await enqueueVaultBlobWrite(generation, blob);
  assertVaultSessionActive(options.lifecycle.vaultSession);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  const snapshot: VaultMemorySnapshot = {
    entries: payload.entries,
    messenger: payload.messenger,
  };
  options.applyMemory(snapshot);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  await reconcileMessengerAttachments(options.readMemory().messenger);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
}

export async function unlockExistingVaultFromDisk(
  masterPassphrase: string,
  lifecycle: VaultLifecycleTicket,
  applyMemory: (snapshot: VaultMemorySnapshot) => void,
): Promise<VaultMemorySnapshot> {
  const existing = await loadVaultBlob();
  if (!existing) {
    throw new Error("No vault found yet. Create one with a master passphrase.");
  }
  const payload = await openVault(masterPassphrase, existing);
  assertVaultSessionActive(lifecycle.vaultSession);
  assertVaultLifecycleMayApplyMemory(lifecycle);
  const snapshot: VaultMemorySnapshot = {
    entries: payload.entries,
    messenger: payload.messenger,
  };
  applyMemory(snapshot);
  assertVaultLifecycleMayApplyMemory(lifecycle);
  await reconcileMessengerAttachments(snapshot.messenger);
  assertVaultLifecycleMayApplyMemory(lifecycle);
  return snapshot;
}