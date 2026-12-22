/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSaveStatusAfterOutboxPersist } from "../src/lib/encrypt-save-status";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import { cloneMessengerState } from "../src/lib/messenger/memory";
import { putMessengerBlob, countMessengerBlobs } from "../src/lib/messenger/blob-store";
import { MessengerController } from "../src/lib/messenger/controller";
import { persistMessengerChange } from "../src/lib/messenger-ui-persist";
import { beginVaultLifecycle } from "../src/lib/vault-lifecycle";
import {
  createNewVaultOnDevice,
  restoreVaultBackupFromFile,
} from "../src/lib/vault-unlock-flow";
import type { VaultMemorySnapshot } from "../src/lib/vault-unlock-flow";
import {
  bumpVaultLockGeneration,
  currentVaultLockGeneration,
} from "../src/lib/vault-session";
import { runRollbackIfVaultSessionMatches } from "../src/lib/vault-session-rollback";
import {
  drainVaultWriteQueue,
  enqueueVaultBlobWrite,
  VaultPersistNotCommittedError,
} from "../src/lib/vault-persist";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import {
  __test_setOpenVaultDbDelayMs,
  loadVaultBlob,
  openVault,
  saveVaultBlob,
  sealVault,
} from "../src/lib/vault";
import * as vaultModule from "../src/lib/vault";

describe("application event-handler flows", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    bumpVaultLockGeneration();
    __test_setOpenVaultDbDelayMs(0);
  });

  it("first-time vault creation persists without requiring vaultUnlocked UI flag", async () => {
    await createNewVaultOnDevice("brand-new-master", defaultMessengerState());
    const blob = await loadVaultBlob();
    expect(blob).not.toBeNull();
    const payload = await openVault("brand-new-master", blob!);
    expect(payload.entries).toHaveLength(0);
  }, 60_000);

  it("lock-during-rejected save rollback does not resurrect secrets after session bump", async () => {
    const session = currentVaultLockGeneration();
    const controller = new MessengerController();
    controller.upsertContact({
      displayName: "Rollback Test",
      notes: "",
      password: "must-not-return",
    });
    const snapshot = cloneMessengerState(controller.state);
    controller.replaceState(defaultMessengerState());
    bumpVaultLockGeneration();
    let rollbackRan = false;
    await persistMessengerChange({
      vaultSession: session,
      mutateAndCommit: async ({ registerMemoryRollback }) => {
        registerMemoryRollback(() => {
          rollbackRan = true;
          controller.replaceState(snapshot);
        });
        throw new VaultPersistNotCommittedError();
      },
      setStatus: () => {},
      successMessage: "never",
    });
    expect(rollbackRan).toBe(false);
    expect(controller.state.contacts).toHaveLength(0);
  });

  it("delayed IndexedDB open cannot commit after vault lock (generation re-check)", async () => {
    const entries = [
      {
        id: "e1",
        label: "stay",
        password: "on-disk",
        note: "",
        createdAt: 1,
      },
    ];
    const good = await sealVault(
      "delay-master",
      sealVaultPayloadShape(entries, defaultMessengerState()),
    );
    await saveVaultBlob(good);
    const beforeCiphertext = (await loadVaultBlob())!.ciphertext;
    const generation = currentVaultLockGeneration();
    const stale = await sealVault(
      "delay-master",
      sealVaultPayloadShape([], defaultMessengerState()),
    );
    __test_setOpenVaultDbDelayMs(60);
    const write = enqueueVaultBlobWrite(generation, stale);
    bumpVaultLockGeneration();
    await expect(write).rejects.toBeInstanceOf(VaultPersistNotCommittedError);
    await drainVaultWriteQueue();
    expect((await loadVaultBlob())!.ciphertext).toBe(beforeCiphertext);
  }, 60_000);

  it("failed backup restore leaves existing attachments and memory untouched", async () => {
    const master = "restore-master";
    const initial = await sealVault(
      master,
      sealVaultPayloadShape([], defaultMessengerState()),
    );
    await saveVaultBlob(initial);
    await putMessengerBlob("inbox", "keep-me", new Blob([new Uint8Array([9, 9, 9])]));
    expect(await countMessengerBlobs("inbox")).toBe(1);

    let memory: VaultMemorySnapshot = {
      entries: [],
      messenger: defaultMessengerState(),
    };
    const backupEntries = [
      { id: "x", label: "L", password: "p", note: "", createdAt: 1 },
    ];
    const backup = await sealVault(
      master,
      sealVaultPayloadShape(backupEntries, defaultMessengerState()),
    );

    vi.spyOn(vaultModule, "saveVaultBlob").mockRejectedValueOnce(new Error("idb-fail"));

    await expect(
      restoreVaultBackupFromFile({
        confirmReplace: () => true,
        masterPassphrase: master,
        backupJson: backup,
        fileSizeBytes: 4096,
        lifecycle: beginVaultLifecycle(),
        readMemory: () => memory,
        applyMemory: (snapshot) => {
          memory = snapshot;
        },
      }),
    ).rejects.toThrow();

    expect(memory.entries).toHaveLength(0);
    expect(await countMessengerBlobs("inbox")).toBe(1);
    vi.restoreAllMocks();
  }, 60_000);

  it("outbox encrypt status helper never returns ok when vault persist failed", () => {
    const status = encryptSaveStatusAfterOutboxPersist({
      trackOutbox: true,
      outboxPersistCommitted: false,
      persistErrorMessage: "vault locked before save finished",
    });
    expect(status.kind).toBe("error");
    expect(status.message).toContain("outbox tracking could not be saved");
    expect(status.message).not.toMatch(/Keep it lossless/);
    const ok = encryptSaveStatusAfterOutboxPersist({
      trackOutbox: true,
      outboxPersistCommitted: true,
    });
    expect(ok.kind).toBe("ok");
  });

  it("runRollbackIfVaultSessionMatches is a no-op after generation bump", () => {
    const session = currentVaultLockGeneration();
    let ran = false;
    bumpVaultLockGeneration();
    runRollbackIfVaultSessionMatches(session, () => {
      ran = true;
    });
    expect(ran).toBe(false);
  });
});