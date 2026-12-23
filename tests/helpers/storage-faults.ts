import { IDBDatabase, IDBFactory } from "fake-indexeddb";

/**
 * Deterministic storage faults for fake-indexeddb, counted in write transactions:
 *
 * - `full`: the write is rolled back the way Chromium reports a full disk, with an `abort` event,
 *   a QuotaExceededError and no `error` event. Later writes work.
 * - `killed-before`: the app dies before the write commits. Nothing after it runs.
 * - `killed-after`: the write commits, but the app dies before it hears so.
 */
export type StorageFault = "full" | "killed-before" | "killed-after";

type Transaction = ReturnType<IDBDatabase["transaction"]> & {
  _abort: (name: string) => void;
};

const realTransaction = IDBDatabase.prototype.transaction;

export function injectStorageFault(fault: StorageFault | null, atWrite = 0) {
  let writes = 0;
  let dead = false;
  let died!: () => void;
  const death = new Promise<"killed">((resolve) => (died = () => resolve("killed")));

  /** The caller keeps a transaction that never answers, as if its process were gone. */
  const silence = (tx: Transaction) => {
    for (const event of ["oncomplete", "onabort", "onerror"]) {
      Object.defineProperty(tx, event, { set: () => {}, get: () => null });
    }
  };

  IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args) {
    const tx = realTransaction.apply(this, args) as Transaction;
    if (dead) {
      silence(tx);
      tx.abort();
      return tx;
    }
    if (args[1] !== "readwrite") return tx;
    writes += 1;
    if (!fault || writes !== atWrite) return tx;
    if (fault === "killed-after") {
      tx.addEventListener("complete", () => {
        dead = true;
        died();
      });
      silence(tx);
      return tx;
    }
    // Fail once every request has succeeded, as a commit does. No `error` event fires then.
    const fail = () => {
      if (fault === "full") {
        tx._abort("QuotaExceededError");
        return;
      }
      dead = true;
      tx.abort();
      died();
    };
    const realStore = tx.objectStore.bind(tx);
    tx.objectStore = (name) => {
      const store = realStore(name);
      for (const method of ["add", "put", "delete"] as const) {
        const real = store[method].bind(store) as (...input: unknown[]) => ReturnType<typeof store.add>;
        store[method] = ((...input: unknown[]) => {
          const request = real(...input);
          request.addEventListener("success", fail);
          return request;
        }) as never;
      }
      return store;
    };
    if (fault === "killed-before") silence(tx);
    return tx;
  } as typeof realTransaction;

  return {
    death,
    writes: () => writes,
    restore: () => {
      IDBDatabase.prototype.transaction = realTransaction;
    },
  };
}

export function freshStorage(): void {
  globalThis.indexedDB = new IDBFactory();
}
