/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  countMessengerBlobs,
  getMessengerBlob,
} from "../src/lib/messenger/blob-store";
import { MessengerController } from "../src/lib/messenger/controller";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import { cloneMessengerState } from "../src/lib/messenger/memory";
import { persistMessengerChange } from "../src/lib/messenger-ui-persist";
import { VaultPersistNotCommittedError } from "../src/lib/vault-persist-errors";
import { drainVaultWriteQueue } from "../src/lib/vault-persist";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import {
  commitVaultPayloadToDisk,
} from "../src/lib/vault-session-mutation";
import { currentVaultLockGeneration } from "../src/lib/vault-session";
import { restoreVaultBackupFromFile } from "../src/lib/vault-unlock-flow";
import { beginVaultLifecycle } from "../src/lib/vault-lifecycle";
import {
  __test_setSaveVaultTxCompleteDelayMs,
  loadVaultBlob,
  openVault,
  saveVaultBlob,
  sealVault,
  type VaultBlob,
} from "../src/lib/vault";
import * as vaultModule from "../src/lib/vault";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("SS-M09 transactional integrity", () => {
  const master = "m09-master";

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    __test_setSaveVaultTxCompleteDelayMs(0);
  });

  it("SS-M09-01: rollback completes inside the queue before the next mutation observes state", async () => {
    const session = currentVaultLockGeneration();
    const controller = new MessengerController();
    controller.upsertContact({
      displayName: "Preexisting",
      notes: "",
      password: "pw",
    });
    const before = cloneMessengerState(controller.state);
    const gate = deferred();
    let secondPassContactCount = -1;

    const first = persistMessengerChange({
      vaultSession: session,
      mutateAndCommit: async ({ registerMemoryRollback }) => {
        registerMemoryRollback(() => controller.replaceState(before));
        controller.upsertContact({
          displayName: "Uncommitted",
          notes: "",
          password: "bad",
        });
        await gate.promise;
        throw new VaultPersistNotCommittedError("simulated commit failure");
      },
      setStatus: () => {},
      successMessage: "n/a",
    });

    const second = persistMessengerChange({
      vaultSession: session,
      mutateAndCommit: async () => {
        secondPassContactCount = controller.state.contacts.length;
        expect(controller.state.contacts.some((c) => c.displayName === "Uncommitted")).toBe(
          false,
        );
      },
      setStatus: () => {},
      successMessage: "n/a",
    });

    queueMicrotask(() => gate.resolve());
    await Promise.all([first, second]);
    expect(secondPassContactCount).toBe(1);
    expect(controller.state.contacts[0]?.displayName).toBe("Preexisting");
  });

  it("SS-M09-02a: failed inbox delete commit keeps attachment blob and restores metadata", async () => {
    const session = currentVaultLockGeneration();
    const controller = new MessengerController();
    const meta = await controller.importInboxFile(
      new File([new Uint8Array([1, 2])], "keep.wav", { type: "audio/wav" }),
      null,
      session,
    );
    expect(await countMessengerBlobs("inbox")).toBe(1);
    const payload = {
      masterPassphrase: master,
      entries: [] as never[],
      messenger: controller.state,
    };
    await saveVaultBlob(await sealVault(master, sealVaultPayloadShape([], controller.state)));

    const outcome = await persistMessengerChange({
      vaultSession: session,
      mutateAndCommit: async ({
        registerMemoryRollback,
        schedulePostCommitAttachmentPurge,
      }) => {
        const snapshot = cloneMessengerState(controller.state);
        registerMemoryRollback(() => controller.replaceState(snapshot));
        controller.removeInboxItemMetadata(meta.id);
        schedulePostCommitAttachmentPurge(() =>
          controller.purgeInboxAttachmentBlob(meta.id, session),
        );
        throw new VaultPersistNotCommittedError("vault commit failed");
      },
      setStatus: () => {},
      successMessage: "n/a",
    });
    expect(outcome.saved).toBe(false);
    expect(controller.state.inbox.some((i) => i.id === meta.id)).toBe(true);
    expect(await countMessengerBlobs("inbox")).toBe(1);
    expect(await getMessengerBlob("inbox", meta.id)).not.toBeNull();
    void payload;
  });

  it("SS-M09-02a: failed outbox delete commit keeps attachment blob and restores metadata", async () => {
    const session = currentVaultLockGeneration();
    const controller = new MessengerController();
    const meta = await controller.addOutboxBlob(
      new Blob([new Uint8Array([3, 4])], { type: "audio/wav" }),
      "out.wav",
      null,
      session,
    );
    await persistMessengerChange({
      vaultSession: session,
      mutateAndCommit: async ({
        registerMemoryRollback,
        schedulePostCommitAttachmentPurge,
      }) => {
        const snapshot = cloneMessengerState(controller.state);
        registerMemoryRollback(() => controller.replaceState(snapshot));
        controller.removeOutboxItemMetadata(meta.id);
        schedulePostCommitAttachmentPurge(() =>
          controller.purgeOutboxAttachmentBlob(meta.id, session),
        );
        throw new VaultPersistNotCommittedError("vault commit failed");
      },
      setStatus: () => {},
      successMessage: "n/a",
    });
    expect(controller.state.outbox.some((o) => o.id === meta.id)).toBe(true);
    expect(await countMessengerBlobs("outbox")).toBe(1);
  });

  it("SS-M09-02b: failed uncommitted inbox import purges orphan attachment blob inside the queue", async () => {
    const session = currentVaultLockGeneration();
    const controller = new MessengerController();
    await saveVaultBlob(await sealVault(master, sealVaultPayloadShape([], controller.state)));
    const outcome = await persistMessengerChange({
      vaultSession: session,
      mutateAndCommit: async ({
        registerMemoryRollback,
        registerOrphanAttachmentIfReverted,
      }) => {
        const snapshot = cloneMessengerState(controller.state);
        registerMemoryRollback(() => controller.replaceState(snapshot));
        const meta = await controller.importInboxFile(
          new File([new Uint8Array([7, 8])], "orphan.wav", { type: "audio/wav" }),
          null,
          session,
        );
        registerOrphanAttachmentIfReverted("inbox", meta.id);
        throw new VaultPersistNotCommittedError("vault commit failed");
      },
      setStatus: () => {},
      successMessage: "n/a",
    });
    expect(outcome.saved).toBe(false);
    expect(controller.state.inbox).toHaveLength(0);
    expect(await countMessengerBlobs("inbox")).toBe(0);
  });

  it("SS-M09-03: failed history opt-out restores history entries and opt-in flag", async () => {
    const session = currentVaultLockGeneration();
    const controller = new MessengerController({
      ...defaultMessengerState(),
      settings: { saveMessageHistory: true },
      history: [
        {
          id: "h1",
          body: "secret body",
          contactId: null,
          sourceFilename: "a.wav",
          recoveredAt: 1,
          inboxItemId: null,
        },
      ],
    });
    const outcome = await persistMessengerChange({
      vaultSession: session,
      mutateAndCommit: async ({ registerMemoryRollback }) => {
        const snapshot = cloneMessengerState(controller.state);
        registerMemoryRollback(() => controller.replaceState(snapshot));
        controller.setHistoryOptIn(false);
        throw new VaultPersistNotCommittedError("vault commit failed");
      },
      setStatus: () => {},
      successMessage: "n/a",
    });
    expect(outcome.saved).toBe(false);
    expect(controller.state.settings.saveMessageHistory).toBe(true);
    expect(controller.state.history).toHaveLength(1);
    expect(controller.state.history[0]?.body).toBe("secret body");
  });

  it("SS-M09-04: outbox mark-sent queued behind restore resolves by ID without mutating detached UI item", async () => {
    const session = currentVaultLockGeneration();
    const staleOutboxId = "stale-outbox-item";
    const restoredOutboxId = "restored-outbox-item";
    const detachedUiItem = {
      id: staleOutboxId,
      filename: "stale.wav",
      sizeBytes: 10,
      createdAt: 1,
      contactId: null,
      markedSent: false,
    };
    const controller = new MessengerController({
      ...defaultMessengerState(),
      outbox: [detachedUiItem],
    });

    const restoredMessenger = {
      ...defaultMessengerState(),
      outbox: [
        {
          id: restoredOutboxId,
          filename: "restored.wav",
          sizeBytes: 10,
          createdAt: 2,
          contactId: null,
          markedSent: false,
        },
      ],
    };
    const backupJson = await sealVault(
      master,
      sealVaultPayloadShape([], restoredMessenger),
    );
    const lifecycle = beginVaultLifecycle();
    const originalOpenVault = vaultModule.openVault;
    vi.spyOn(vaultModule, "openVault").mockImplementation(async (passphrase, blob: VaultBlob) => {
      if (blob === backupJson) {
        return { entries: [], messenger: restoredMessenger };
      }
      return originalOpenVault(passphrase, blob);
    });
    __test_setSaveVaultTxCompleteDelayMs(80);

    let memoryMessenger = controller.state;
    const restorePromise = restoreVaultBackupFromFile({
      masterPassphrase: master,
      backupJson,
      fileSizeBytes: 4096,
      lifecycle,
      readMemory: () => ({ entries: [], messenger: memoryMessenger }),
      applyMemory: (snapshot) => {
        memoryMessenger = snapshot.messenger;
        controller.replaceState(snapshot.messenger);
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 15));
    const markAsSent = !detachedUiItem.markedSent;
    const outcome = await persistMessengerChange({
      vaultSession: session,
      mutateAndCommit: async ({ registerMemoryRollback }) => {
        const snapshot = cloneMessengerState(controller.state);
        registerMemoryRollback(() => controller.replaceState(snapshot));
        const current = controller.state.outbox.find((o) => o.id === detachedUiItem.id);
        if (!current) {
          throw new VaultPersistNotCommittedError("Outbox item no longer exists.");
        }
        current.markedSent = markAsSent;
        await commitVaultPayloadToDisk({
          masterPassphrase: master,
          entries: [],
          messenger: controller.state,
        });
      },
      setStatus: () => {},
      successMessage: "marked",
    });

    await restorePromise;
    await drainVaultWriteQueue();

    expect(outcome.saved).toBe(false);
    expect(detachedUiItem.markedSent).toBe(false);
    const restored = controller.state.outbox.find((o) => o.id === restoredOutboxId);
    expect(restored?.markedSent).toBe(false);
    expect(controller.state.outbox.some((o) => o.id === staleOutboxId)).toBe(false);
  }, 60_000);

  it("SS-M09-05: post-commit onSuccess error does not roll back committed messenger state", async () => {
    const session = currentVaultLockGeneration();
    const controller = new MessengerController();
    await saveVaultBlob(await sealVault(master, sealVaultPayloadShape([], controller.state)));
    const outcome = await persistMessengerChange({
      vaultSession: session,
      mutateAndCommit: async () => {
        controller.upsertContact({
          displayName: "Committed",
          notes: "",
          password: "pw",
        });
        await commitVaultPayloadToDisk({
          masterPassphrase: master,
          entries: [],
          messenger: controller.state,
        });
      },
      setStatus: () => {},
      successMessage: "saved",
      onSuccess: () => {
        throw new Error("UI render failed");
      },
    });
    expect(outcome.saved).toBe(true);
    expect(controller.state.contacts).toHaveLength(1);
    expect(controller.state.contacts[0]?.displayName).toBe("Committed");
    const blob = await loadVaultBlob();
    const opened = await openVault(master, blob!);
    expect(opened.messenger.contacts[0]?.displayName).toBe("Committed");
  });
});