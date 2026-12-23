/** The device or browser refused a write because there is no room left. */
export class StorageFullError extends Error {
  constructor(message = "There is not enough storage left. Free some space and try again.", options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StorageFullError";
  }
}

export function openDatabase(name: string, version: number, stores: string[]): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onupgradeneeded = () => {
      for (const store of stores) {
        if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB failed."));
  });
}

/** A write that has reached the disk once it completes, so later steps can rely on it after a power cut. */
export function writeTransaction(db: IDBDatabase, stores: string | string[]): IDBTransaction {
  return db.transaction(stores, "readwrite", { durability: "strict" });
}

/**
 * Settles once the transaction has ended. A full disk ends it with `abort` and no `error` event, so
 * waiting for `error` alone would wait forever and block every later vault save.
 */
export function transactionDone(tx: IDBTransaction, failure: string): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => {
      const cause = tx.error;
      reject(
        cause?.name === "QuotaExceededError"
          ? new StorageFullError(undefined, { cause })
          : (cause ?? new Error(failure)),
      );
    };
  });
}

/** Run one read and close the connection. */
export async function readFrom<T>(
  db: IDBDatabase,
  store: string,
  read: (store: IDBObjectStore) => IDBRequest<T>,
  failure: string,
): Promise<T> {
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readonly");
      const request = read(tx.objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error(failure));
      tx.onabort = () => reject(tx.error ?? new Error(failure));
    });
  } finally {
    db.close();
  }
}
