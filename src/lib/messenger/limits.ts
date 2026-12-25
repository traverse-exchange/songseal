import { MAX_MEMORY_BITMAP_BYTES } from "../stego";
import { VaultTooLargeError } from "../vault-persist-errors";
import type { MessengerState } from "./types";

/** Per attachment — aligned with hardened `main` PCM/memory ceiling (`MAX_MEMORY_BITMAP_BYTES`). */
export const MAX_MESSENGER_ATTACHMENT_BYTES = MAX_MEMORY_BITMAP_BYTES;

/**
 * Largest backup file that adding something may lead to. Builds from before there was one
 * import no more than this. Backups hold no audio.
 */
export const MAX_VAULT_BACKUP_BYTES = 8 * 1024 * 1024;

/**
 * Largest backup file that can be imported. Far above the limit for saving, because earlier versions
 * saved and exported vaults of any size.
 */
export const MAX_VAULT_BACKUP_IMPORT_BYTES = 64 * 1024 * 1024;

export const MAX_MESSENGER_ITEMS_PER_MAILBOX = 200;
export const MAX_MESSENGER_CONTACTS = 200;
export const MAX_MESSENGER_HISTORY_ITEMS = 500;

/**
 * Combined raw WAV bytes of every stored song, set-aside ones included. A device usually runs out
 * sooner, which `assertDeviceHasRoomFor` and the failed write itself catch.
 */
export const MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES = 4 * 1024 * 1024 * 1024;

export function formatStorage(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  if (mib >= 1024) return `${Number((mib / 1024).toFixed(1))} GiB`;
  return `${mib < 10 ? Number(mib.toFixed(1)) : Math.round(mib)} MiB`;
}

/** Bytes of audio this vault accounts for on this device. */
export function messengerStoredBytes(state: MessengerState): number {
  const present = (rows: { sizeBytes: number; audioMissing?: true }[]) => rows.filter((row) => !row.audioMissing);
  return (
    messengerAttachmentBytesUsed(present(state.inbox), present(state.outbox)) +
    messengerAttachmentBytesUsed((state.setAside ?? []).map((song) => song.item), [])
  );
}

export function messengerAttachmentBytesUsed(
  inbox: { sizeBytes: number }[],
  outbox: { sizeBytes: number }[],
): number {
  return (
    inbox.reduce((sum, item) => sum + item.sizeBytes, 0) +
    outbox.reduce((sum, item) => sum + item.sizeBytes, 0)
  );
}

export function assertMessengerAggregateAttachmentBytes(
  currentBytes: number,
  addBytes: number,
): void {
  const next = currentBytes + addBytes;
  if (!Number.isSafeInteger(currentBytes) || !Number.isSafeInteger(addBytes)) {
    throw new Error("The size of the stored songs is not known, so this song was not added.");
  }
  if (next > MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES) {
    throw new Error(
      `Messenger attachment storage is full (aggregate limit ${formatStorage(MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES)} across inbox, outbox and set-aside songs). Delete WAVs to free space.`,
    );
  }
}

/** Reject restored or imported metadata that exceeds Phase 1 caps. */
export function assertMessengerStateWithinLimits(state: {
  contacts: unknown[];
  inbox: unknown[];
  outbox: unknown[];
  history: unknown[];
}): void {
  if (state.contacts.length > MAX_MESSENGER_CONTACTS) {
    throw new Error(
      `This backup has too many contacts (maximum ${MAX_MESSENGER_CONTACTS}).`,
    );
  }
  if (state.inbox.length > MAX_MESSENGER_ITEMS_PER_MAILBOX) {
    throw new Error(
      `This backup has too many inbox items (maximum ${MAX_MESSENGER_ITEMS_PER_MAILBOX}).`,
    );
  }
  if (state.outbox.length > MAX_MESSENGER_ITEMS_PER_MAILBOX) {
    throw new Error(
      `This backup has too many outbox items (maximum ${MAX_MESSENGER_ITEMS_PER_MAILBOX}).`,
    );
  }
  if (state.history.length > MAX_MESSENGER_HISTORY_ITEMS) {
    throw new Error(
      `This backup has too many history entries (maximum ${MAX_MESSENGER_HISTORY_ITEMS}).`,
    );
  }
}

export function assertMessengerAttachmentSize(sizeBytes: number): void {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    throw new Error("The size of this audio file is not valid.");
  }
  if (sizeBytes === 0) {
    throw new Error("The audio file is empty.");
  }
  if (sizeBytes > MAX_MESSENGER_ATTACHMENT_BYTES) {
    const maxMiB = Math.round(MAX_MESSENGER_ATTACHMENT_BYTES / (1024 * 1024));
    throw new Error(
      `This WAV exceeds the local size limit (${maxMiB} MiB), matching Songseal's audio memory ceiling.`,
    );
  }
}

export function assertMailboxHasCapacity(itemCount: number, label: "Inbox" | "Outbox"): void {
  if (itemCount >= MAX_MESSENGER_ITEMS_PER_MAILBOX) {
    throw new Error(
      `${label} is full (maximum ${MAX_MESSENGER_ITEMS_PER_MAILBOX} items). Delete an entry before adding another. Entries without audio can be removed under Song storage on the Password Vault tab.`,
    );
  }
}

export function assertContactCapacity(contactCount: number): void {
  if (contactCount >= MAX_MESSENGER_CONTACTS) {
    throw new Error(
      `Contact book is full (maximum ${MAX_MESSENGER_CONTACTS} contacts).`,
    );
  }
}

export function assertHistoryCapacity(historyCount: number): void {
  if (historyCount >= MAX_MESSENGER_HISTORY_ITEMS) {
    throw new Error(
      `Message history is full (maximum ${MAX_MESSENGER_HISTORY_ITEMS} entries). Delete old messages first.`,
    );
  }
}

export function assertVaultBackupImportSize(sizeBytes: number): void {
  if (sizeBytes > MAX_VAULT_BACKUP_IMPORT_BYTES) {
    throw new Error(
      `This vault backup file is too large (maximum ${MAX_VAULT_BACKUP_IMPORT_BYTES / (1024 * 1024)} MiB).`,
    );
  }
}

/**
 * Refuse a save that would make the backup larger than allowed. Vaults from builds without this limit
 * can be over it already, and may still be changed as long as they do not grow.
 */
export function assertVaultMayBeSaved(backupBytes: number, savedBackupBytes: number): void {
  if (backupBytes > Math.max(MAX_VAULT_BACKUP_BYTES, savedBackupBytes)) {
    throw new VaultTooLargeError(
      `Not saved: your vault would be too large to back up (maximum ${formatStorage(MAX_VAULT_BACKUP_BYTES)}). Everything saved before is unchanged. Delete old messages from your history, or other entries you no longer need, and try again.`,
    );
  }
}

/** Songs set aside while restoring can take a backup that was just small enough over the limit. */
export function assertRestoredVaultSize(backupBytes: number): void {
  if (backupBytes > MAX_VAULT_BACKUP_IMPORT_BYTES) {
    throw new VaultTooLargeError(
      `Not imported: this backup, together with any songs set aside on this device, is too large (maximum ${formatStorage(MAX_VAULT_BACKUP_IMPORT_BYTES)}). Your vault is unchanged.`,
    );
  }
}
