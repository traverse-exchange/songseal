import { MAX_MEMORY_BITMAP_BYTES } from "../stego";

/** Per attachment — aligned with hardened `main` PCM/memory ceiling (`MAX_MEMORY_BITMAP_BYTES`). */
export const MAX_MESSENGER_ATTACHMENT_BYTES = MAX_MEMORY_BITMAP_BYTES;

/** Metadata-only encrypted vault backup JSON (WAV blobs are not embedded). */
export const MAX_VAULT_BACKUP_IMPORT_BYTES = 8 * 1024 * 1024;

export const MAX_MESSENGER_ITEMS_PER_MAILBOX = 200;
export const MAX_MESSENGER_CONTACTS = 200;
export const MAX_MESSENGER_HISTORY_ITEMS = 500;

/** Combined raw WAV bytes across inbox and outbox IndexedDB attachments. */
export const MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES =
  MAX_MESSENGER_ATTACHMENT_BYTES * MAX_MESSENGER_ITEMS_PER_MAILBOX;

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
  if (next > MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES) {
    const capMiB = Math.round(MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES / (1024 * 1024));
    throw new Error(
      `Messenger attachment storage is full (aggregate limit ${capMiB} MiB across inbox and outbox). Delete WAVs to free space.`,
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
  if (sizeBytes <= 0) {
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
      `${label} is full (maximum ${MAX_MESSENGER_ITEMS_PER_MAILBOX} items). Delete an entry before adding another.`,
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