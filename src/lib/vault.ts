import {
  bytesToBase64,
  randomBytes,
  toArrayBuffer,
  utf8Bytes,
  utf8Text,
  wipe,
} from "./bytes";
import {
  deriveBitsFromPassword,
  importAesKey,
  IV_BYTES,
  PBKDF2_ITERATIONS,
  SALT_BYTES,
} from "./crypto";
import {
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
} from "./vault-persist-errors";
import { currentVaultLockGeneration } from "./vault-session";
import { assertVaultKdfIterations, validateVaultBlobEnvelope } from "./vault-kdf";
import {
  parseVaultPayload,
  snapshotVaultPayload,
  type VaultPayload,
} from "./vault-payload";

export interface VaultEntry {
  id: string;
  label: string;
  password: string;
  note: string;
  createdAt: number;
}

export interface VaultBlob {
  v: 1;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

const DB_NAME = "songseal-vault";
const STORE_NAME = "vault";
const RECORD_KEY = "primary";

export function createEntryId(): string {
  return bytesToBase64(randomBytes(12)).replace(/[+/=]/g, "").slice(0, 16);
}

export async function sealVault(
  masterPassphrase: string,
  payload: VaultPayload,
  iterations = PBKDF2_ITERATIONS,
): Promise<VaultBlob> {
  if (!masterPassphrase) {
    throw new Error("A master passphrase is required.");
  }
  assertVaultKdfIterations(iterations);
  const frozen = snapshotVaultPayload(payload);
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const raw = await deriveBitsFromPassword(masterPassphrase, salt, 256, iterations);
  const key = await importAesKey(raw);
  wipe(raw);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(utf8Bytes(JSON.stringify(frozen))),
    ),
  );
  return {
    v: 1,
    kdf: "PBKDF2-SHA256",
    iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext),
  };
}

export async function openVault(
  masterPassphrase: string,
  blob: VaultBlob,
): Promise<VaultPayload> {
  if (!masterPassphrase) {
    throw new Error("A master passphrase is required.");
  }
  const { salt, iv, ciphertext, iterations } = validateVaultBlobEnvelope(blob);
  const raw = await deriveBitsFromPassword(
    masterPassphrase,
    salt,
    256,
    iterations,
  );
  const key = await importAesKey(raw);
  wipe(raw);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ciphertext),
    );
  } catch {
    throw new Error("Could not unlock the vault. Check the master passphrase.");
  }
  // The passphrase was right, so problems from here on are about the contents.
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Text(new Uint8Array(plain)));
  } catch {
    throw new Error("Vault contents are invalid.");
  }
  return parseVaultPayload(parsed);
}

/** @internal Simulated IndexedDB open latency for regression tests. */
let openVaultDbDelayMs = 0;

/** @internal Delay between `put` and transaction `complete` for lifecycle regression tests. */
let saveVaultTxCompleteDelayMs = 0;

export function __test_setOpenVaultDbDelayMs(ms: number): void {
  openVaultDbDelayMs = ms;
}

export function __test_setSaveVaultTxCompleteDelayMs(ms: number): void {
  saveVaultTxCompleteDelayMs = ms;
}

/** @internal Fires once after vault blob `put` (tests only — deterministic lock-during-commit barriers). */
let onVaultBlobPut: (() => void) | null = null;

export function __test_setOnVaultBlobPut(handler: (() => void) | null): void {
  onVaultBlobPut = handler;
}

function assertVaultWriteGeneration(expectedGeneration: number): void {
  if (expectedGeneration !== currentVaultLockGeneration()) {
    throw new VaultPersistNotCommittedError();
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = () => {
      const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB failed."));
    };
    if (openVaultDbDelayMs > 0) {
      setTimeout(open, openVaultDbDelayMs);
      return;
    }
    open();
  });
}

export async function loadVaultBlob(): Promise<VaultBlob | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const request = tx.objectStore(STORE_NAME).get(RECORD_KEY);
    request.onsuccess = () => resolve((request.result as VaultBlob | undefined) ?? null);
    request.onerror = () => reject(request.error ?? new Error("Could not read the vault."));
  });
}

export async function saveVaultBlob(
  blob: VaultBlob,
  options?: { expectedGeneration?: number },
): Promise<void> {
  const generation = options?.expectedGeneration;
  if (generation !== undefined) {
    assertVaultWriteGeneration(generation);
  }
  const db = await openDb();
  if (generation !== undefined) {
    assertVaultWriteGeneration(generation);
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    try {
      if (generation !== undefined) {
        assertVaultWriteGeneration(generation);
      }
      tx.objectStore(STORE_NAME).put(blob, RECORD_KEY);
      onVaultBlobPut?.();
    } catch (error) {
      try {
        tx.abort();
      } catch {
        /* ignore */
      }
      reject(error);
      return;
    }
    tx.oncomplete = () => {
      const finish = (): void => {
        if (generation !== undefined) {
          if (generation !== currentVaultLockGeneration()) {
            reject(new VaultPersistCommittedButSessionEndedError());
            return;
          }
        }
        resolve();
      };
      if (saveVaultTxCompleteDelayMs > 0) {
        setTimeout(finish, saveVaultTxCompleteDelayMs);
        return;
      }
      finish();
    };
    tx.onerror = () => reject(tx.error ?? new Error("Could not save the vault."));
  });
}

export async function clearVaultBlob(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(RECORD_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not clear the vault."));
  });
}

/** Drop decrypted vault entries from memory (strings are cleared by removing references). */
export function clearVaultEntries(entries: VaultEntry[]): void {
  for (const entry of entries) {
    entry.password = "";
    entry.label = "";
    entry.note = "";
  }
  entries.length = 0;
}

export function vaultBlobLooksEncrypted(blob: VaultBlob, payload: VaultPayload): boolean {
  const serialized = JSON.stringify(blob);
  return payload.entries.every(
    (entry) =>
      !serialized.includes(entry.password) &&
      (entry.label.length < 4 || !serialized.includes(entry.label)),
  );
}

export type { VaultPayload } from "./vault-payload";
