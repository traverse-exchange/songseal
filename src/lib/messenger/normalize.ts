import { createEntryId } from "../vault";
import { MAX_MESSENGER_ATTACHMENT_BYTES } from "./limits";
import { defaultMessengerSettings, defaultMessengerState } from "./defaults";
import type {
  InboxItemMeta,
  MessageHistoryItem,
  MessengerContact,
  MessengerSettings,
  MessengerState,
  OutboxItemMeta,
  SetAsideSong,
} from "./types";

export function normalizeId(raw: unknown): string {
  return raw == null || raw === "" ? createEntryId() : String(raw);
}

export function normalizeTime(raw: unknown, fallback = Date.now()): number {
  const time = Number(raw ?? fallback);
  return Number.isFinite(time) && time >= 0 ? time : fallback;
}

/** Two rows with one id would share one stored song, so deleting either would delete the other's audio. */
export function withUniqueIds<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.map((row) => {
    const unique = seen.has(row.id) ? { ...row, id: createEntryId() } : row;
    seen.add(unique.id);
    return unique;
  });
}

function oneOfEach(songs: SetAsideSong[]): SetAsideSong[] {
  const seen = new Set<string>();
  return songs.filter((song) => {
    const key = `${song.kind}/${song.item.id}`;
    return !seen.has(key) && seen.add(key);
  });
}

function normalizeContact(raw: unknown): MessengerContact {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const now = Date.now();
  return {
    id: normalizeId(obj.id),
    displayName: String(obj.displayName ?? ""),
    notes: String(obj.notes ?? ""),
    password: String(obj.password ?? ""),
    createdAt: normalizeTime(obj.createdAt, now),
    updatedAt: normalizeTime(obj.updatedAt ?? obj.createdAt, now),
  };
}

/** A size that is not a whole number of bytes would switch off the storage limits, so treat it as unknown. */
function normalizeSize(raw: unknown): number {
  const size = Number(raw);
  return Number.isSafeInteger(size) && size > 0 && size <= MAX_MESSENGER_ATTACHMENT_BYTES ? size : 0;
}

function normalizeSha256(raw: unknown): { sha256?: string } {
  return typeof raw === "string" && /^[0-9a-f]{64}$/.test(raw) ? { sha256: raw } : {};
}

function normalizeInbox(raw: unknown): InboxItemMeta {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const status = obj.status === "opened" ? "opened" : "sealed";
  return {
    id: normalizeId(obj.id),
    filename: String(obj.filename ?? "received.wav"),
    sizeBytes: normalizeSize(obj.sizeBytes),
    ...normalizeSha256(obj.sha256),
    importedAt: normalizeTime(obj.importedAt),
    contactId: obj.contactId == null || obj.contactId === "" ? null : String(obj.contactId),
    status,
  };
}

function normalizeOutbox(raw: unknown): OutboxItemMeta {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    id: normalizeId(obj.id),
    filename: String(obj.filename ?? "songseal-encoded.wav"),
    sizeBytes: normalizeSize(obj.sizeBytes),
    ...normalizeSha256(obj.sha256),
    createdAt: normalizeTime(obj.createdAt),
    contactId: obj.contactId == null || obj.contactId === "" ? null : String(obj.contactId),
    markedSent: Boolean(obj.markedSent),
  };
}

function normalizeHistory(raw: unknown): MessageHistoryItem {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    id: normalizeId(obj.id),
    body: String(obj.body ?? ""),
    contactId: obj.contactId == null || obj.contactId === "" ? null : String(obj.contactId),
    sourceFilename: String(obj.sourceFilename ?? ""),
    recoveredAt: normalizeTime(obj.recoveredAt),
    inboxItemId: obj.inboxItemId == null || obj.inboxItemId === "" ? null : String(obj.inboxItemId),
  };
}

function normalizeSetAside(raw: unknown): SetAsideSong[] {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const item = obj.item as { id?: unknown } | null | undefined;
  // Without a known mailbox and id this cannot point at any audio. The next check finds the audio again.
  if (typeof item?.id !== "string" || item.id === "") return [];
  const reason = obj.reason === "deleted" || obj.reason === "replaced" ? obj.reason : "unlisted";
  const at = normalizeTime(obj.at);
  if (obj.kind === "inbox") return [{ kind: "inbox", reason, at, item: normalizeInbox(item) }];
  if (obj.kind === "outbox") return [{ kind: "outbox", reason, at, item: normalizeOutbox(item) }];
  return [];
}

function normalizeSettings(raw: unknown): MessengerSettings {
  const base = defaultMessengerSettings();
  if (!raw || typeof raw !== "object") return base;
  const obj = raw as Record<string, unknown>;
  return {
    saveMessageHistory: obj.saveMessageHistory === true,
  };
}

export function normalizeMessengerState(raw: unknown): MessengerState {
  const base = defaultMessengerState();
  if (!raw || typeof raw !== "object") return base;
  const obj = raw as Record<string, unknown>;
  const settings = normalizeSettings(obj.settings);
  const history = settings.saveMessageHistory
    ? Array.isArray(obj.history)
      ? withUniqueIds(obj.history.map(normalizeHistory))
      : []
    : [];
  const setAside = Array.isArray(obj.setAside) ? oneOfEach(obj.setAside.flatMap(normalizeSetAside)) : [];
  return {
    contacts: Array.isArray(obj.contacts) ? withUniqueIds(obj.contacts.map(normalizeContact)) : [],
    inbox: Array.isArray(obj.inbox) ? withUniqueIds(obj.inbox.map(normalizeInbox)) : [],
    outbox: Array.isArray(obj.outbox) ? withUniqueIds(obj.outbox.map(normalizeOutbox)) : [],
    history,
    settings,
    ...(setAside.length > 0 ? { setAside } : {}),
  };
}