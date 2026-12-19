import { bytesToBase64, randomBytes } from "./bytes";
import { defaultMessengerState } from "./messenger/defaults";
import type { VaultEntry } from "./vault";
import { normalizeMessengerState } from "./messenger/normalize";
import type { MessengerState } from "./messenger/types";

export interface VaultPayload {
  entries: VaultEntry[];
  messenger: MessengerState;
}

function newEntryId(): string {
  return bytesToBase64(randomBytes(12)).replace(/[+/=]/g, "").slice(0, 16);
}

function normalizeEntry(raw: unknown): VaultEntry {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    id: String(obj.id ?? newEntryId()),
    label: String(obj.label ?? ""),
    password: String(obj.password ?? ""),
    note: String(obj.note ?? ""),
    createdAt: Number(obj.createdAt ?? Date.now()),
  };
}

export function vaultPayloadFromEntries(entries: VaultEntry[]): VaultPayload {
  return {
    entries,
    messenger: defaultMessengerState(),
  };
}

export function parseVaultPayload(parsed: unknown): VaultPayload {
  if (Array.isArray(parsed)) {
    return {
      entries: parsed.map(normalizeEntry),
      messenger: defaultMessengerState(),
    };
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    const entries = Array.isArray(obj.entries) ? obj.entries.map(normalizeEntry) : [];
    const messenger = normalizeMessengerState(obj.messenger);
    if (!Array.isArray(obj.entries) && entries.length === 0) {
      throw new Error("Vault contents are invalid.");
    }
    return { entries, messenger };
  }
  throw new Error("Vault contents are invalid.");
}

export function vaultPayloadLooksEncrypted(
  blobJson: string,
  payload: VaultPayload,
): boolean {
  const sensitive: string[] = [];
  for (const entry of payload.entries) {
    sensitive.push(entry.password);
    if (entry.label.length >= 4) sensitive.push(entry.label);
  }
  for (const contact of payload.messenger.contacts) {
    sensitive.push(contact.password);
    if (contact.displayName.length >= 4) sensitive.push(contact.displayName);
  }
  for (const item of payload.messenger.history) {
    if (item.body.length >= 4) sensitive.push(item.body);
  }
  return sensitive.every((value) => value.length === 0 || !blobJson.includes(value));
}