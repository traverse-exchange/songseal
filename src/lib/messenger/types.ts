export type InboxItemStatus = "sealed" | "opened";

export interface MessengerContact {
  id: string;
  displayName: string;
  notes: string;
  /** Shared secret for this contact, encrypted inside the vault blob at rest. */
  password: string;
  createdAt: number;
  updatedAt: number;
}

export interface InboxItemMeta {
  id: string;
  filename: string;
  /** 0 when unknown. */
  sizeBytes: number;
  /** Lowercase hex of the exact WAV bytes. Absent on songs added before this was recorded. */
  sha256?: string;
  /** Set while the vault is open if this device does not have the audio. Not read back from disk. */
  audioMissing?: true;
  importedAt: number;
  contactId: string | null;
  status: InboxItemStatus;
}

export interface OutboxItemMeta {
  id: string;
  filename: string;
  /** 0 when unknown. */
  sizeBytes: number;
  /** Lowercase hex of the exact WAV bytes. Absent on songs added before this was recorded. */
  sha256?: string;
  /** Set while the vault is open if this device does not have the audio. Not read back from disk. */
  audioMissing?: true;
  createdAt: number;
  contactId: string | null;
  /** User-marked when they believe the song was shared. */
  markedSent: boolean;
}

export interface MessageHistoryItem {
  id: string;
  body: string;
  contactId: string | null;
  sourceFilename: string;
  recoveredAt: number;
  inboxItemId: string | null;
}

/**
 * - `deleted`: the user deleted it, and its audio is removed as soon as possible.
 * - `replaced`: a restored backup did not list it.
 * - `unlisted`: its audio was found without a vault entry, for example after an interrupted import.
 */
export type SetAsideReason = "deleted" | "replaced" | "unlisted";

/** Audio on this device that is in neither the inbox nor the outbox. */
export type SetAsideSong = { reason: SetAsideReason; at: number } & (
  | { kind: "inbox"; item: InboxItemMeta }
  | { kind: "outbox"; item: OutboxItemMeta }
);

export interface MessengerSettings {
  /** Default OFF — recovered plaintext is never persisted unless enabled. */
  saveMessageHistory: boolean;
}

export interface MessengerState {
  contacts: MessengerContact[];
  inbox: InboxItemMeta[];
  outbox: OutboxItemMeta[];
  history: MessageHistoryItem[];
  settings: MessengerSettings;
  setAside?: SetAsideSong[];
}

export const MESSENGER_IDENTITY_DISCLAIMER =
  "A matching shared password only proves knowledge of that secret — not who sent a file.";

export const MESSENGER_STORAGE_DISCLAIMER =
  "Sealed WAV carrier audio is stored unencrypted in local IndexedDB. Contact names, shared secrets, inbox/outbox metadata, and opt-in message history are AES-256-GCM encrypted inside your vault.";