import {
  base64ToBytes,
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
  entries: VaultEntry[],
  iterations = PBKDF2_ITERATIONS,
): Promise<VaultBlob> {
  if (!masterPassphrase) {
    throw new Error("A master passphrase is required.");
  }
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const raw = await deriveBitsFromPassword(masterPassphrase, salt, 256, iterations);
  const key = await importAesKey(raw);
  wipe(raw);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(utf8Bytes(JSON.stringify(entries))),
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
): Promise<VaultEntry[]> {
  if (!masterPassphrase) {
    throw new Error("A master passphrase is required.");
  }
  if (blob.v !== 1 || blob.kdf !== "PBKDF2-SHA256") {
    throw new Error("This vault backup uses an unsupported format.");
  }
  const salt = base64ToBytes(blob.salt);
  const iv = base64ToBytes(blob.iv);
  const ciphertext = base64ToBytes(blob.ciphertext);
  const raw = await deriveBitsFromPassword(
    masterPassphrase,
    salt,
    256,
    blob.iterations,
  );
  const key = await importAesKey(raw);
  wipe(raw);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ciphertext),
    );
    const parsed = JSON.parse(utf8Text(new Uint8Array(plain))) as VaultEntry[];
    if (!Array.isArray(parsed)) {
      throw new Error("Vault contents are invalid.");
    }
    return parsed.map((entry) => ({
      id: String(entry.id ?? createEntryId()),
      label: String(entry.label ?? ""),
      password: String(entry.password ?? ""),
      note: String(entry.note ?? ""),
      createdAt: Number(entry.createdAt ?? Date.now()),
    }));
  } catch {
    throw new Error("Could not unlock the vault. Check the master passphrase.");
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB failed."));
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

export async function saveVaultBlob(blob: VaultBlob): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(blob, RECORD_KEY);
    tx.oncomplete = () => resolve();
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

export function vaultBlobLooksEncrypted(blob: VaultBlob, entries: VaultEntry[]): boolean {
  const serialized = JSON.stringify(blob);
  return entries.every(
    (entry) =>
      !serialized.includes(entry.password) &&
      (entry.label.length < 4 || !serialized.includes(entry.label)),
  );
}
