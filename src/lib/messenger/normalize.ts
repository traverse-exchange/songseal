import { createEntryId } from "../vault";
import { defaultMessengerSettings, defaultMessengerState } from "./defaults";
import type {
  InboxItemMeta,
  MessageHistoryItem,
  MessengerContact,
  MessengerSettings,
  MessengerState,
  OutboxItemMeta,
} from "./types";

function normalizeContact(raw: unknown): MessengerContact {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const now = Date.now();
  return {
    id: String(obj.id ?? createEntryId()),
    displayName: String(obj.displayName ?? ""),
    notes: String(obj.notes ?? ""),
    password: String(obj.password ?? ""),
    createdAt: Number(obj.createdAt ?? now),
    updatedAt: Number(obj.updatedAt ?? obj.createdAt ?? now),
  };
}

function normalizeInbox(raw: unknown): InboxItemMeta {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const status = obj.status === "opened" ? "opened" : "sealed";
  return {
    id: String(obj.id ?? createEntryId()),
    filename: String(obj.filename ?? "received.wav"),
    sizeBytes: Number(obj.sizeBytes ?? 0),
    importedAt: Number(obj.importedAt ?? Date.now()),
    contactId: obj.contactId == null || obj.contactId === "" ? null : String(obj.contactId),
    status,
  };
}

function normalizeOutbox(raw: unknown): OutboxItemMeta {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    id: String(obj.id ?? createEntryId()),
    filename: String(obj.filename ?? "songseal-encoded.wav"),
    sizeBytes: Number(obj.sizeBytes ?? 0),
    createdAt: Number(obj.createdAt ?? Date.now()),
    contactId: obj.contactId == null || obj.contactId === "" ? null : String(obj.contactId),
    markedSent: Boolean(obj.markedSent),
  };
}

function normalizeHistory(raw: unknown): MessageHistoryItem {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    id: String(obj.id ?? createEntryId()),
    body: String(obj.body ?? ""),
    contactId: obj.contactId == null || obj.contactId === "" ? null : String(obj.contactId),
    sourceFilename: String(obj.sourceFilename ?? ""),
    recoveredAt: Number(obj.recoveredAt ?? Date.now()),
    inboxItemId: obj.inboxItemId == null || obj.inboxItemId === "" ? null : String(obj.inboxItemId),
  };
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
      ? obj.history.map(normalizeHistory)
      : []
    : [];
  return {
    contacts: Array.isArray(obj.contacts) ? obj.contacts.map(normalizeContact) : [],
    inbox: Array.isArray(obj.inbox) ? obj.inbox.map(normalizeInbox) : [],
    outbox: Array.isArray(obj.outbox) ? obj.outbox.map(normalizeOutbox) : [],
    history,
    settings,
  };
}