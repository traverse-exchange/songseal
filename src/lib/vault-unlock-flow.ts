import { reconcileMessengerAttachments, type MessengerAudioCheck } from "./messenger/reconcile";
import { setAsideAfterRestore } from "./messenger/set-aside";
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
import type { VaultBlob, VaultEntry, VaultPayload } from "./vault";
import { loadVaultBlob, openVault, sealVault, serializeVaultBackup, WrongPassphraseError } from "./vault";
import { assertRestoredVaultSize, assertVaultBackupImportSize } from "./messenger/limits";

export type VaultMemorySnapshot = {
  entries: VaultEntry[];
  messenger: MessengerState;
};

/**
 * Open a vault with the passphrase as typed or, if that is wrong, with its accents in the other form.
 * Devices differ in whether they type "é" as one character or two. Returns the form that worked,
 * which later saves must use, so that every device can still open the vault.
 */
async function openVaultInAnyForm(
  typed: string,
  blob: VaultBlob,
): Promise<{ payload: VaultPayload; masterPassphrase: string }> {
  const forms = new Set([typed, typed.normalize("NFC"), typed.normalize("NFD")]);
  for (const masterPassphrase of forms) {
    try {
      return { payload: await openVault(masterPassphrase, blob), masterPassphrase };
    } catch (error) {
      if (!(error instanceof WrongPassphraseError)) throw error;
    }
  }
  throw new WrongPassphraseError();
}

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

/** What restoring a backup would delete from the open vault, set aside (songs), or change back to how it was. */
export type VaultRestoreLoss = { songs: number; records: number; changed: number };

function sameContents(a: object, b: object): boolean {
  // `audioMissing` describes this device, not the song.
  const ordered = (value: object) =>
    JSON.stringify(Object.entries(value).filter(([key]) => key !== "audioMissing").sort(([x], [y]) => (x < y ? -1 : 1)));
  return ordered(a) === ordered(b);
}

type SongRow = { id: string; audioMissing?: true };

export function vaultRestoreLoss(
  current: VaultMemorySnapshot,
  backup: VaultMemorySnapshot,
): VaultRestoreLoss {
  const missing = (now: { id: string }[], then: { id: string }[]): number => {
    const kept = new Set(then.map((item) => item.id));
    return now.filter((item) => !kept.has(item.id)).length;
  };
  const withAudio = (rows: SongRow[]) => rows.filter((row) => !row.audioMissing);
  const withoutAudio = (rows: SongRow[]) => rows.filter((row) => row.audioMissing);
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
      missing(withAudio(current.messenger.inbox), backup.messenger.inbox) +
      missing(withAudio(current.messenger.outbox), backup.messenger.outbox),
    records:
      missing(withoutAudio(current.messenger.inbox), backup.messenger.inbox) +
      missing(withoutAudio(current.messenger.outbox), backup.messenger.outbox) +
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
  const { payload } = await openVaultInAnyForm(options.masterPassphrase, options.backupJson);
  assertVaultSessionActive(options.lifecycle.vaultSession);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  if (!options.confirmReplace(vaultRestoreLoss(options.readMemory(), payload))) {
    return { restored: false };
  }
  const generation = currentVaultLockGeneration();
  assertVaultSessionActive(options.lifecycle.vaultSession);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  // Saved together with the restored rows, so no crash can separate a song from its name.
  const setAside = setAsideAfterRestore(options.readMemory().messenger, payload.messenger);
  if (setAside.length > 0) payload.messenger.setAside = setAside;
  else delete payload.messenger.setAside;
  await executeVaultSealAndCommit(generation, async () => {
    const sealed = await sealVault(
      options.masterPassphrase,
      sealVaultPayloadShape(payload.entries, payload.messenger),
    );
    assertRestoredVaultSize(serializeVaultBackup(sealed).length);
    return sealed;
  });
  assertVaultSessionActive(options.lifecycle.vaultSession);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  const snapshot: VaultMemorySnapshot = {
    entries: payload.entries,
    messenger: payload.messenger,
  };
  options.applyMemory(snapshot);
  assertVaultLifecycleMayApplyMemory(options.lifecycle);
  const { missingAudio } = await reconcileMessengerAttachments(
    options.readMemory().messenger,
    () => assertVaultLifecycleMayApplyMemory(options.lifecycle),
  );
  return { restored: true, songsWithoutAudio: missingAudio };
}

export async function restoreVaultBackupFromFile(
  options: RestoreVaultBackupOptions,
): Promise<RestoreVaultBackupResult> {
  return runVaultOperationExclusive(() => restoreVaultBackupFromFileCore(options));
}

export async function unlockExistingVaultFromDisk(
  typedPassphrase: string,
  lifecycle: VaultLifecycleTicket,
  applyMemory: (snapshot: VaultMemorySnapshot) => void,
): Promise<VaultMemorySnapshot & { audioCheck: MessengerAudioCheck; masterPassphrase: string }> {
  return runVaultOperationExclusive(async () => {
    const existing = await loadVaultBlob();
    if (!existing) {
      throw new Error("No vault found yet. Create one with a master passphrase.");
    }
    const { payload, masterPassphrase } = await openVaultInAnyForm(typedPassphrase, existing);
    assertVaultSessionActive(lifecycle.vaultSession);
    assertVaultLifecycleMayApplyMemory(lifecycle);
    const snapshot: VaultMemorySnapshot = {
      entries: payload.entries,
      messenger: payload.messenger,
    };
    // Before the vault is shown, so the first list already says which songs have no audio.
    const audioCheck = await reconcileMessengerAttachments(snapshot.messenger, () =>
      assertVaultLifecycleMayApplyMemory(lifecycle),
    );
    applyMemory(snapshot);
    assertVaultLifecycleMayApplyMemory(lifecycle);
    return { ...snapshot, audioCheck, masterPassphrase };
  });
}