import { bytesToHex } from "../spec-bytes";
import { openDatabase, readFrom, StorageFullError, transactionDone, writeTransaction } from "../idb";

const DB_NAME = "songseal-messenger-blobs";
const DB_VERSION = 1;
const INBOX_STORE = "inbox";
const OUTBOX_STORE = "outbox";

export type MessengerBlobKind = "inbox" | "outbox";

function storeName(kind: MessengerBlobKind): string {
  return kind === "inbox" ? INBOX_STORE : OUTBOX_STORE;
}

function openDb(): Promise<IDBDatabase> {
  return openDatabase(DB_NAME, DB_VERSION, [INBOX_STORE, OUTBOX_STORE]);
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

/** Store new audio and return its SHA-256. Fails if the id is taken, so stored audio is never replaced. */
export async function putMessengerBlob(
  kind: MessengerBlobKind,
  id: string,
  blob: Blob,
): Promise<string> {
  if (putMessengerBlobFailure) {
    const err = putMessengerBlobFailure;
    putMessengerBlobFailure = null;
    throw err;
  }
  if (putMessengerBlobDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, putMessengerBlobDelayMs));
  }
  const bytes = await blob.arrayBuffer();
  const sha256 = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  const db = await openDb();
  try {
    const tx = writeTransaction(db, storeName(kind));
    const done = transactionDone(tx, "Could not store audio.");
    tx.objectStore(storeName(kind)).add(bytes, id);
    await done;
  } catch (error) {
    if (error instanceof StorageFullError) {
      throw new StorageFullError(
        "Could not store audio: local attachment storage is full. Delete inbox or outbox WAVs to free space.",
        { cause: error },
      );
    }
    throw error;
  } finally {
    db.close();
  }
  return sha256;
}

/** Reads the keys only, never the audio. */
export async function listMessengerBlobIds(kind: MessengerBlobKind): Promise<string[]> {
  const keys = await readFrom(
    await openDb(),
    storeName(kind),
    (store) => store.getAllKeys(),
    "Could not list audio keys.",
  );
  return keys.map(String);
}

export async function getMessengerBlob(kind: MessengerBlobKind, id: string): Promise<Blob | null> {
  const result: unknown = await readFrom(
    await openDb(),
    storeName(kind),
    (store) => store.get(id),
    "Could not read audio.",
  );
  if (result instanceof ArrayBuffer) return new Blob([result], { type: "audio/wav" });
  return result instanceof Blob ? result : null;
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
  try {
    const tx = writeTransaction(db, storeName(kind));
    const done = transactionDone(tx, "Could not delete audio.");
    tx.objectStore(storeName(kind)).delete(id);
    await done;
  } finally {
    db.close();
  }
}

export async function countMessengerBlobs(kind: MessengerBlobKind): Promise<number> {
  return readFrom(
    await openDb(),
    storeName(kind),
    (store) => store.count(),
    "Could not count audio entries.",
  );
}

export async function wipeMessengerBlobStore(): Promise<void> {
  const db = await openDb();
  try {
    const tx = writeTransaction(db, [INBOX_STORE, OUTBOX_STORE]);
    const done = transactionDone(tx, "Could not clear audio store.");
    tx.objectStore(INBOX_STORE).clear();
    tx.objectStore(OUTBOX_STORE).clear();
    await done;
  } finally {
    db.close();
  }
}
