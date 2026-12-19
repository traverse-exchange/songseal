const DB_NAME = "songseal-messenger-blobs";
const DB_VERSION = 1;
const INBOX_STORE = "inbox";
const OUTBOX_STORE = "outbox";

export type MessengerBlobKind = "inbox" | "outbox";

function storeName(kind: MessengerBlobKind): string {
  return kind === "inbox" ? INBOX_STORE : OUTBOX_STORE;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(INBOX_STORE)) {
        db.createObjectStore(INBOX_STORE);
      }
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        db.createObjectStore(OUTBOX_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB failed."));
  });
}

/** @internal Simulated IndexedDB latency for integration tests. */
let putMessengerBlobDelayMs = 0;

/** @internal Force the next putMessengerBlob call to reject (tests only). */
let putMessengerBlobFailure: Error | null = null;

export function __test_setPutMessengerBlobFailure(error: Error | null): void {
  putMessengerBlobFailure = error;
}

export function __test_setPutMessengerBlobDelayMs(ms: number): void {
  putMessengerBlobDelayMs = ms;
  if (ms > 0) {
    putMessengerBlobFailure = null;
  }
}

export async function putMessengerBlob(
  kind: MessengerBlobKind,
  id: string,
  blob: Blob,
): Promise<void> {
  if (putMessengerBlobFailure) {
    const err = putMessengerBlobFailure;
    putMessengerBlobFailure = null;
    throw err;
  }
  if (putMessengerBlobDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, putMessengerBlobDelayMs));
  }
  const bytes = await blob.arrayBuffer();
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName(kind), "readwrite");
    tx.objectStore(storeName(kind)).put(bytes, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => {
      const err = tx.error;
      if (err && (err as DOMException).name === "QuotaExceededError") {
        reject(
          new Error(
            "Could not store audio: local attachment storage is full. Delete inbox or outbox WAVs to free space.",
          ),
        );
        return;
      }
      reject(err ?? new Error("Could not store audio."));
    };
  });
}

export async function listMessengerBlobIds(kind: MessengerBlobKind): Promise<string[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName(kind), "readonly");
    const request = tx.objectStore(storeName(kind)).getAllKeys();
    request.onsuccess = () => resolve((request.result as IDBValidKey[]).map(String));
    request.onerror = () => reject(request.error ?? new Error("Could not list audio keys."));
  });
}

export async function getMessengerBlob(kind: MessengerBlobKind, id: string): Promise<Blob | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName(kind), "readonly");
    const request = tx.objectStore(storeName(kind)).get(id);
    request.onsuccess = () => {
      const result = request.result;
      if (result instanceof ArrayBuffer) {
        resolve(new Blob([result], { type: "audio/wav" }));
        return;
      }
      if (result instanceof Blob) {
        resolve(result);
        return;
      }
      resolve(null);
    };
    request.onerror = () => reject(request.error ?? new Error("Could not read audio."));
  });
}

/** @internal Deterministic barrier before delete runs (tests only). */
let deleteMessengerBlobAwait: Promise<void> | null = null;

export function __test_setDeleteMessengerBlobAwait(promise: Promise<void> | null): void {
  deleteMessengerBlobAwait = promise;
}

export async function deleteMessengerBlob(kind: MessengerBlobKind, id: string): Promise<void> {
  if (deleteMessengerBlobAwait) {
    await deleteMessengerBlobAwait;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName(kind), "readwrite");
    tx.objectStore(storeName(kind)).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not delete audio."));
  });
}

export async function countMessengerBlobs(kind: MessengerBlobKind): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName(kind), "readonly");
    const request = tx.objectStore(storeName(kind)).count();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not count audio entries."));
  });
}

export async function wipeMessengerBlobStore(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([INBOX_STORE, OUTBOX_STORE], "readwrite");
    tx.objectStore(INBOX_STORE).clear();
    tx.objectStore(OUTBOX_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not clear audio store."));
  });
}