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
  sizeBytes: number;
  importedAt: number;
  contactId: string | null;
  status: InboxItemStatus;
}

export interface OutboxItemMeta {
  id: string;
  filename: string;
  sizeBytes: number;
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
}

export const MESSENGER_IDENTITY_DISCLAIMER =
  "A matching shared password only proves knowledge of that secret — not who sent a file.";

export const MESSENGER_STORAGE_DISCLAIMER =
  "Sealed WAV carrier audio is stored unencrypted in local IndexedDB. Contact names, shared secrets, inbox/outbox metadata, and opt-in message history are AES-256-GCM encrypted inside your vault.";