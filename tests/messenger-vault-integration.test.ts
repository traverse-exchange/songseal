/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/messenger/limits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/messenger/limits")>();
  return {
    ...actual,
    MAX_MESSENGER_ATTACHMENT_BYTES: 32,
    MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES: 48,
  };
});

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as cryptoModule from "../src/lib/crypto";
import {
  __test_setPutMessengerBlobDelayMs,
  countMessengerBlobs,
  getMessengerBlob,
  putMessengerBlob,
  wipeMessengerBlobStore,
} from "../src/lib/messenger/blob-store";
import { MessengerController } from "../src/lib/messenger/controller";
import { messengerAttachmentBytesUsed } from "../src/lib/messenger/limits";
import { reconcileMessengerAttachments } from "../src/lib/messenger/reconcile";
import {
  drainVaultWriteQueue,
  enqueueVaultBlobWrite,
  runSerializedVaultPersist,
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "../src/lib/vault-persist";
import { writeVaultLockTimeoutMs } from "../src/lib/vault-lock";
import { persistMessengerChange } from "../src/lib/messenger-ui-persist";
import * as vaultModule from "../src/lib/vault";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import {
  bumpVaultLockGeneration,
  currentVaultLockGeneration,
} from "../src/lib/vault-session";
import {
  __test_setSaveVaultTxCompleteDelayMs,
  loadVaultBlob,
  openVault,
  saveVaultBlob,
  sealVault,
  type VaultEntry,
} from "../src/lib/vault";

const vaultEntries: VaultEntry[] = [
  {
    id: "race-entry",
    label: "Keep me",
    password: "entry-password-should-survive",
    note: "",
    createdAt: 1,
  },
];

describe("vault persist race (real sealVault + IndexedDB)", () => {
  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory();
    bumpVaultLockGeneration();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not seal an empty vault if entries are cleared during PBKDF2", async () => {
    const payload = sealVaultPayloadShape(vaultEntries, {
      contacts: [],
      inbox: [],
      outbox: [],
      history: [],
      settings: { saveMessageHistory: false },
    });
    const originalDerive = cryptoModule.deriveBitsFromPassword;
    vi.spyOn(cryptoModule, "deriveBitsFromPassword").mockImplementation(async (...args) => {
      payload.entries.length = 0;
      await new Promise((r) => setTimeout(r, 30));
      return originalDerive(...args);
    });
    const blob = await sealVault("persist-master", payload);
    const opened = await openVault("persist-master", blob);
    expect(opened.entries).toHaveLength(1);
    expect(opened.entries[0]?.password).toBe("entry-password-should-survive");
  }, 60_000);

  it("skips IndexedDB commit when lock generation changes during sealVault", async () => {
    const generation = currentVaultLockGeneration();
    const goodPayload = sealVaultPayloadShape(vaultEntries, {
      contacts: [],
      inbox: [],
      outbox: [],
      history: [],
      settings: { saveMessageHistory: false },
    });
    const goodBlob = await sealVault("lock-master", goodPayload);
    await saveVaultBlob(goodBlob);
    const verifyGood = await openVault("lock-master", goodBlob);
    expect(verifyGood.entries[0]?.label).toBe("Keep me");

    const originalDerive = cryptoModule.deriveBitsFromPassword;
    vi.spyOn(cryptoModule, "deriveBitsFromPassword").mockImplementation(async (...args) => {
      await new Promise((r) => setTimeout(r, 40));
      return originalDerive(...args);
    });

    vaultEntries.length = 0;
    const emptyLooking = sealVaultPayloadShape([], {
      contacts: [],
      inbox: [],
      outbox: [],
      history: [],
      settings: { saveMessageHistory: false },
    });
    const sealPromise = sealVault("lock-master", emptyLooking);
    bumpVaultLockGeneration();
    const staleBlob = await sealPromise;
    await expect(enqueueVaultBlobWrite(generation, staleBlob)).rejects.toBeInstanceOf(
      VaultPersistNotCommittedError,
    );
    await drainVaultWriteQueue();

    const onDisk = await loadVaultBlob();
    expect(onDisk).not.toBeNull();
    expect(onDisk!.ciphertext).toBe(goodBlob.ciphertext);
    const restored = await openVault("lock-master", onDisk!);
    expect(restored.entries).toHaveLength(1);
    expect(restored.entries[0]?.label).toBe("Keep me");
    expect(restored.entries[0]?.password).toBe("entry-password-should-survive");
  }, 60_000);

  it("serializes concurrent saves so slower KDF cannot overwrite a newer snapshot", async () => {
    const master = "concurrent-save-master";
    const entryA: VaultEntry = {
      id: "entry-a",
      label: "Alpha",
      password: "pw-alpha",
      note: "",
      createdAt: 1,
    };
    const entryB: VaultEntry = {
      id: "entry-b",
      label: "Beta",
      password: "pw-beta",
      note: "",
      createdAt: 2,
    };
    const messenger = {
      contacts: [],
      inbox: [],
      outbox: [],
      history: [],
      settings: { saveMessageHistory: false },
    };
    const generation = currentVaultLockGeneration();
    let sealCalls = 0;
    const originalDerive = cryptoModule.deriveBitsFromPassword;
    vi.spyOn(cryptoModule, "deriveBitsFromPassword").mockImplementation(async (...args) => {
      sealCalls += 1;
      if (sealCalls === 1) {
        await new Promise((r) => setTimeout(r, 50));
      }
      return originalDerive(...args);
    });

    const saveOne = runSerializedVaultPersist(generation, async () =>
      sealVault(master, sealVaultPayloadShape([entryA], messenger)),
    );
    const saveTwo = runSerializedVaultPersist(generation, async () =>
      sealVault(master, sealVaultPayloadShape([entryA, entryB], messenger)),
    );
    await Promise.all([saveOne, saveTwo]);
    await drainVaultWriteQueue();

    const onDisk = await loadVaultBlob();
    expect(onDisk).not.toBeNull();
    const opened = await openVault(master, onDisk!);
    expect(opened.entries).toHaveLength(2);
    expect(opened.entries.map((e) => e.label).sort()).toEqual(["Alpha", "Beta"]);
  }, 120_000);
});

describe("vault IndexedDB commit outcome reporting", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    bumpVaultLockGeneration();
    __test_setSaveVaultTxCompleteDelayMs(0);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __test_setSaveVaultTxCompleteDelayMs(0);
  });

  it("reports uncommitted write when generation changes before put (disk unchanged)", async () => {
    const generation = currentVaultLockGeneration();
    const entries: VaultEntry[] = [
      { id: "keep", label: "Keep", password: "keep-pw", note: "", createdAt: 1 },
    ];
    const goodBlob = await sealVault(
      "outcome-master",
      sealVaultPayloadShape(entries, {
        contacts: [],
        inbox: [],
        outbox: [],
        history: [],
        settings: { saveMessageHistory: false },
      }),
    );
    await saveVaultBlob(goodBlob);
    const beforeCiphertext = (await loadVaultBlob())!.ciphertext;

    const emptyBlob = await sealVault(
      "outcome-master",
      sealVaultPayloadShape([], {
        contacts: [],
        inbox: [],
        outbox: [],
        history: [],
        settings: { saveMessageHistory: false },
      }),
    );
    bumpVaultLockGeneration();
    await expect(
      enqueueVaultBlobWrite(generation, emptyBlob),
    ).rejects.toBeInstanceOf(VaultPersistNotCommittedError);
    await drainVaultWriteQueue();
    expect((await loadVaultBlob())!.ciphertext).toBe(beforeCiphertext);
    const restored = await openVault("outcome-master", (await loadVaultBlob())!);
    expect(restored.entries).toHaveLength(1);
  }, 60_000);

  it("reports committed-but-locked when generation changes after IDB commit", async () => {
    const generation = currentVaultLockGeneration();
    const oldEntries: VaultEntry[] = [
      { id: "old", label: "Old", password: "old-pw", note: "", createdAt: 1 },
    ];
    const newEntries: VaultEntry[] = [
      { id: "new", label: "New", password: "new-pw", note: "", createdAt: 2 },
    ];
    const oldBlob = await sealVault(
      "commit-master",
      sealVaultPayloadShape(oldEntries, {
        contacts: [],
        inbox: [],
        outbox: [],
        history: [],
        settings: { saveMessageHistory: false },
      }),
    );
    await saveVaultBlob(oldBlob);
    const newBlob = await sealVault(
      "commit-master",
      sealVaultPayloadShape(newEntries, {
        contacts: [],
        inbox: [],
        outbox: [],
        history: [],
        settings: { saveMessageHistory: false },
      }),
    );

    __test_setSaveVaultTxCompleteDelayMs(50);
    const write = enqueueVaultBlobWrite(generation, newBlob);
    await new Promise((r) => setTimeout(r, 10));
    bumpVaultLockGeneration();
    await expect(write).rejects.toBeInstanceOf(VaultPersistCommittedButSessionEndedError);
    await drainVaultWriteQueue();

    const onDisk = await loadVaultBlob();
    expect(onDisk).not.toBeNull();
    expect(onDisk!.ciphertext).toBe(newBlob.ciphertext);
    expect(onDisk!.ciphertext).not.toBe(oldBlob.ciphertext);
    const restored = await openVault("commit-master", onDisk!);
    expect(restored.entries).toHaveLength(1);
    expect(restored.entries[0]?.label).toBe("New");
  }, 60_000);
});

describe("messenger vault-session guards (real controller + delayed IDB)", () => {
  const fixture = () =>
    readFileSync(join(import.meta.dirname, "../spec/fixtures/v2-regression.wav"));

  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory();
    __test_setPutMessengerBlobDelayMs(0);
    await wipeMessengerBlobStore();
    bumpVaultLockGeneration();
  });

  afterEach(() => {
    __test_setPutMessengerBlobDelayMs(0);
  });

  it("does not add inbox metadata if vault locks during IndexedDB put", async () => {
    const controller = new MessengerController();
    const session = currentVaultLockGeneration();
    __test_setPutMessengerBlobDelayMs(50);
    const importPromise = controller.importInboxFile(
      new File([fixture()], "stale-name.wav", { type: "audio/wav" }),
      null,
      session,
    );
    bumpVaultLockGeneration();
    await expect(importPromise).rejects.toMatchObject({ name: "AbortError" });
    expect(controller.state.inbox).toHaveLength(0);
    expect(await countMessengerBlobs("inbox")).toBe(0);
  });

  it("does not add history when vault session ends during decrypt", async () => {
    const controller = new MessengerController();
    controller.setHistoryOptIn(true);
    const session = currentVaultLockGeneration();
    const meta = await controller.importInboxFile(
      new File([fixture()], "vector.wav", { type: "audio/wav" }),
      null,
      session,
    );
    const delayDecrypt = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 40));
      bumpVaultLockGeneration();
      return "recovered-after-lock";
    });
    const lockedController = new MessengerController(controller.state, delayDecrypt);
    await expect(
      lockedController.decryptInboxItem(meta.id, "wrong", { vaultSession: session }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(lockedController.listHistory()).toHaveLength(0);
  });

  it("keeps unlisted audio and rows without audio on unlock", async () => {
    const controller = new MessengerController();
    const session = currentVaultLockGeneration();
    const meta = await controller.importInboxFile(
      new File([fixture()], "keep.wav", { type: "audio/wav" }),
      null,
      session,
    );
    await putMessengerBlob("inbox", "orphan-id", new Blob([fixture()]));
    controller.state.inbox = controller.state.inbox.filter((item) => item.id !== meta.id);
    const missingMeta = {
      id: "missing-blob",
      filename: "ghost.wav",
      sizeBytes: 10,
      importedAt: Date.now(),
      contactId: null,
      status: "sealed" as const,
    };
    controller.state.inbox.push(missingMeta);

    const result = await reconcileMessengerAttachments(controller.state);
    expect(result).toEqual({ checked: true, missingAudio: 1, newlySetAside: 2 });
    expect(controller.state.inbox).toEqual([{ ...missingMeta, audioMissing: true }]);
    expect(controller.listSetAside().map((song) => song.item.id).sort()).toEqual([meta.id, "orphan-id"].sort());
    expect(await countMessengerBlobs("inbox")).toBe(2);
  });

  it("does not apply stale imports to a later vault session", async () => {
    const controller = new MessengerController();
    const session1 = currentVaultLockGeneration();
    __test_setPutMessengerBlobDelayMs(60);
    const pending = controller.importInboxFile(
      new File([fixture()], "session-leak.wav", { type: "audio/wav" }),
      null,
      session1,
    );
    bumpVaultLockGeneration();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    bumpVaultLockGeneration();
    const session3 = currentVaultLockGeneration();
    expect(controller.state.inbox).toHaveLength(0);
    await expect(
      controller.importInboxFile(
        new File([fixture()], "clean.wav", { type: "audio/wav" }),
        null,
        session3,
      ),
    ).resolves.toBeDefined();
    expect(controller.listInbox()).toHaveLength(1);
    expect(controller.listInbox()[0]?.filename).toBe("clean.wav");
  });

  it("enforces aggregate attachment storage across mailboxes", async () => {
    const limits = await import("../src/lib/messenger/limits");
    const aggregateSpy = vi
      .spyOn(limits, "assertMessengerAggregateAttachmentBytes")
      .mockImplementation((used, add) => {
        if (used + add > 40) {
          throw new Error("Messenger attachment storage is full (aggregate limit test).");
        }
      });
    const controller = new MessengerController();
    const session = currentVaultLockGeneration();
    await controller.importInboxFile(new File([new Uint8Array(28)], "a.wav"), null, session);
    await expect(
      controller.importInboxFile(new File([new Uint8Array(20)], "b.wav"), null, session),
    ).rejects.toThrow(/aggregate limit/);
    expect(aggregateSpy).toHaveBeenCalledTimes(2);
    aggregateSpy.mockRestore();
  });
});

describe("persistence acceptance criteria", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    bumpVaultLockGeneration();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("AC1 zero data loss: rejects stale vault write without mutating on-disk ciphertext", async () => {
    const entries: VaultEntry[] = [
      {
        id: "ac1-entry",
        label: "AC1",
        password: "entry-password-should-survive",
        note: "",
        createdAt: 1,
      },
    ];
    const payload = sealVaultPayloadShape(entries, {
      contacts: [],
      inbox: [],
      outbox: [],
      history: [],
      settings: { saveMessageHistory: false },
    });
    const blob = await sealVault("ac1-master", payload);
    await saveVaultBlob(blob);
    const before = (await loadVaultBlob())!.ciphertext;
    bumpVaultLockGeneration();
    await expect(
      enqueueVaultBlobWrite(currentVaultLockGeneration() - 1, {
        ...blob,
        ciphertext: "dGVzdA==",
      }),
    ).rejects.toBeInstanceOf(VaultPersistNotCommittedError);
    await drainVaultWriteQueue();
    expect((await loadVaultBlob())!.ciphertext).toBe(before);
    const onDisk = await loadVaultBlob();
    expect(onDisk).not.toBeNull();
    const opened = await openVault("ac1-master", onDisk!);
    expect(opened.entries[0]?.password).toBe("entry-password-should-survive");
  }, 60_000);

  it("AC2 zero cross-session leakage: delayed import cannot commit metadata after generation bumps", async () => {
    const controller = new MessengerController();
    const session = currentVaultLockGeneration();
    __test_setPutMessengerBlobDelayMs(40);
    const pending = controller.importInboxFile(
      new File([new Uint8Array([1, 2, 3])], "late.wav", { type: "audio/wav" }),
      null,
      session,
    );
    bumpVaultLockGeneration();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(controller.state.inbox).toHaveLength(0);
    expect(await countMessengerBlobs("inbox")).toBe(0);
  });

  it("AC3 zero silent persistence failures: vault IndexedDB errors and persist helper reject success", async () => {
    vi.spyOn(vaultModule, "saveVaultBlob").mockRejectedValue(new Error("idb-fail"));
    const generation = currentVaultLockGeneration();
    const blob = await sealVault(
      "storage-master",
      sealVaultPayloadShape(vaultEntries, {
        contacts: [],
        inbox: [],
        outbox: [],
        history: [],
        settings: { saveMessageHistory: false },
      }),
    );
    await expect(enqueueVaultBlobWrite(generation, blob)).rejects.toBeInstanceOf(
      VaultStorageError,
    );
    let successReported = false;
    const outcome = await persistMessengerChange({
      vaultSession: generation,
      mutateAndCommit: async () => {
        await enqueueVaultBlobWrite(generation, blob);
      },
      setStatus: (_message, kind) => {
        if (kind === "ok") successReported = true;
      },
      successMessage: "should-not-show",
    });
    expect(outcome.saved).toBe(false);
    expect(successReported).toBe(false);
  }, 60_000);

  it("AC3 surfaces localStorage preference write failures", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    expect(() => writeVaultLockTimeoutMs(60_000)).toThrow(/Could not save preference/);
  });

  it("AC3 surfaces IndexedDB attachment write failures from import path", async () => {
    const { __test_setPutMessengerBlobFailure } = await import("../src/lib/messenger/blob-store");
    __test_setPutMessengerBlobFailure(new Error("Could not store audio."));
    const controller = new MessengerController();
    const session = currentVaultLockGeneration();
    await expect(
      controller.importInboxFile(
        new File([new Uint8Array(8)], "fail.wav", { type: "audio/wav" }),
        null,
        session,
      ),
    ).rejects.toThrow(/Could not store audio/);
    expect(controller.state.inbox).toHaveLength(0);
  });
});