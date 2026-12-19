import { bytesToBase64, randomBytes } from "./bytes";
import { defaultMessengerState } from "./messenger/defaults";
import { assertMessengerStateWithinLimits } from "./messenger/limits";
import { normalizeMessengerState } from "./messenger/normalize";
import { cloneMessengerState } from "./messenger/memory";
import type { MessengerState } from "./messenger/types";
import type { VaultEntry } from "./vault";

/** Inner JSON schema written by current Songseal builds (`schemaVersion` on vault plaintext). */
export const VAULT_INNER_SCHEMA_VERSION = 2;

export interface VaultPayload {
  /** Absent or `1` — legacy array-only or pre-version messenger payloads. `2` — explicit schema. */
  schemaVersion?: number;
  entries: VaultEntry[];
  messenger: MessengerState;
}

/** Deep clone vault plaintext before any async KDF work (immune to lock-time mutation). */
export function snapshotVaultPayload(payload: VaultPayload): VaultPayload {
  return JSON.parse(JSON.stringify(payload)) as VaultPayload;
}

export function sealVaultPayloadShape(
  entries: VaultEntry[],
  messenger: MessengerState,
): VaultPayload {
  return {
    schemaVersion: VAULT_INNER_SCHEMA_VERSION,
    entries: entries.map((entry) => ({ ...entry })),
    messenger: cloneMessengerState(messenger),
  };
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
    schemaVersion: 1,
    entries,
    messenger: defaultMessengerState(),
  };
}

export function parseVaultPayload(parsed: unknown): VaultPayload {
  if (Array.isArray(parsed)) {
    const payload: VaultPayload = {
      schemaVersion: 1,
      entries: parsed.map(normalizeEntry),
      messenger: defaultMessengerState(),
    };
    assertMessengerStateWithinLimits(payload.messenger);
    return payload;
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    const schemaVersion =
      typeof obj.schemaVersion === "number" ? obj.schemaVersion : 1;
    if (schemaVersion > VAULT_INNER_SCHEMA_VERSION) {
      throw new Error(
        "This vault was saved with a newer Songseal version. Update the app to open it.",
      );
    }
    const entries = Array.isArray(obj.entries) ? obj.entries.map(normalizeEntry) : [];
    const messenger = normalizeMessengerState(obj.messenger);
    if (!Array.isArray(obj.entries) && entries.length === 0) {
      throw new Error("Vault contents are invalid.");
    }
    const payload: VaultPayload = { schemaVersion, entries, messenger };
    assertMessengerStateWithinLimits(payload.messenger);
    return payload;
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