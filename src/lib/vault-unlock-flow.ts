import { reconcileMessengerAttachments } from "./messenger/reconcile";
import type { MessengerState } from "./messenger/types";
import { assertVaultBlobKdfParameters } from "./vault-kdf";
import {
  assertVaultLifecycleMayApplyMemory,
  runVaultOperationExclusive,
  type VaultLifecycleTicket,
} from "./vault-lifecycle";
import { executeVaultSealAndCommit } from "./vault-persist";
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
  await executeVaultSealAndCommit(generation, async () => {
    const payload = sealVaultPayloadShape(entries, messenger);
    return sealVault(masterPassphrase, payload);
  });
  if (lifecycle) {
    assertVaultLifecycleMayApplyMemory(lifecycle);
  }
}

export async function createNewVaultOnDevice(
  masterPassphrase: string,
  emptyMessenger: MessengerState,
  lifecycle?: VaultLifecycleTicket,
): Promise<void> {
  return runVaultOperationExclusive(async () => {
    const existing = await loadVaultBlob();
    if (existing) {
      throw new Error("A vault already exists on this device. Unlock it instead.");
    }
    await persistInitialVaultBlob(masterPassphrase, [], emptyMessenger, lifecycle);
  });
}

/** What restoring a backup would delete from the open vault, or change back to how it was. */
export type VaultRestoreLoss = { songs: number; records: number; changed: number };

function sameContents(a: object, b: object): boolean {
  const ordered = (value: object) => JSON.stringify(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)));
  return ordered(a) === ordered(b);
}

export function vaultRestoreLoss(
  current: VaultMemorySnapshot,
  backup: VaultMemorySnapshot,
): VaultRestoreLoss {
  const missing = (now: { id: string }[], then: { id: string }[]): number => {
    const kept = new Set(then.map((item) => item.id));
    return now.filter((item) => !kept.has(item.id)).length;
  };
  const changed = (now: { id: string }[], then: { id: string }[]): number => {
    const before = new Map(then.map((item) => [item.id, item]));
    return now.filter((item) => {
      const old = before.get(item.id);
      return old !== undefined && !sameContents(item, old);
    }).length;
  };
  return {
    changed:
      changed(current.entries, backup.entries) +
      changed(current.messenger.contacts, backup.messenger.contacts) +
      changed(current.messenger.history, backup.messenger.history) +
      changed(current.messenger.inbox, backup.messenger.inbox) +
      changed(current.messenger.outbox, backup.messenger.outbox),
    songs:
      missing(current.messenger.inbox, backup.messenger.inbox) +
      missing(current.messenger.outbox, backup.messenger.outbox),
    records:
      missing(current.entries, backup.entries) +
      missing(current.messenger.contacts, backup.messenger.contacts) +
      missing(current.messenger.history, backup.messenger.history),
  };
}

export type RestoreVaultBackupOptions = {
  masterPassphrase: string;
  backupJson: VaultBlob;
  fileSizeBytes: number;
  lifecycle: VaultLifecycleTicket;
  readMemory: () => VaultMemorySnapshot;
  applyMemory: (snapshot: VaultMemorySnapshot) => void;
  /** Asked before anything is replaced. Returning false leaves the vault as it is. */
  confirmReplace: (loss: VaultRestoreLoss) => boolean;
};

export type RestoreVaultBackupResult =
  | { restored: false }
  /** Songs the backup lists but whose audio is not on this device. Backups hold no audio. */
  | { restored: true; songsWithoutAudio: number };

export async function restoreVaultBackupFromFileCore(
  options: RestoreVaultBackupOptions,
): Promise<RestoreVaultBackupResult> {
  assertVaultBackupImportSize(options.fileSizeBytes);
  assertVaultBlobKdfParameters(options.backupJson);
  const payload = await openVault(options.masterPassphrase, options.backupJson);
  assertVaultSessionActive(options.lifecycle.vaultSession);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  if (!options.confirmReplace(vaultRestoreLoss(options.readMemory(), payload))) {
    return { restored: false };
  }
  const generation = currentVaultLockGeneration();
  assertVaultSessionActive(options.lifecycle.vaultSession);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  await executeVaultSealAndCommit(generation, async () =>
    sealVault(
      options.masterPassphrase,
      sealVaultPayloadShape(payload.entries, payload.messenger),
    ),
  );
  assertVaultSessionActive(options.lifecycle.vaultSession);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  const snapshot: VaultMemorySnapshot = {
    entries: payload.entries,
    messenger: payload.messenger,
  };
  options.applyMemory(snapshot);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  const { missingBlobMetaRemoved } = await reconcileMessengerAttachments(
    options.readMemory().messenger,
  );
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  return { restored: true, songsWithoutAudio: missingBlobMetaRemoved };
}

export async function restoreVaultBackupFromFile(
  options: RestoreVaultBackupOptions,
): Promise<RestoreVaultBackupResult> {
  return runVaultOperationExclusive(() => restoreVaultBackupFromFileCore(options));
}

export async function unlockExistingVaultFromDisk(
  masterPassphrase: string,
  lifecycle: VaultLifecycleTicket,
  applyMemory: (snapshot: VaultMemorySnapshot) => void,
): Promise<VaultMemorySnapshot> {
  return runVaultOperationExclusive(async () => {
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
  });
}