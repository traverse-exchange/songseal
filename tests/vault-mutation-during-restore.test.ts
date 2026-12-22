/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessengerController } from "../src/lib/messenger/controller";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import { persistMessengerChange } from "../src/lib/messenger-ui-persist";
import { beginVaultLifecycle } from "../src/lib/vault-lifecycle";
import { drainVaultWriteQueue } from "../src/lib/vault-persist";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import {
  bumpVaultLockGeneration,
  currentVaultLockGeneration,
} from "../src/lib/vault-session";
import {
  commitVaultPayloadToDisk,
  runVaultSessionMutation,
} from "../src/lib/vault-session-mutation";
import {
  restoreVaultBackupFromFile,
  type VaultMemorySnapshot,
} from "../src/lib/vault-unlock-flow";
import {
  __test_setSaveVaultTxCompleteDelayMs,
  loadVaultBlob,
  openVault,
  saveVaultBlob,
  sealVault,
  type VaultEntry,
} from "../src/lib/vault";
import * as vaultModule from "../src/lib/vault";

function entry(id: string, label: string, password: string): VaultEntry {
  return { id, label, password, note: "", createdAt: 1 };
}

describe("mutations during backup restore (UI handler regression)", () => {
  const master = "mutation-restore-master";
  const messenger = defaultMessengerState();

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    bumpVaultLockGeneration();
    __test_setSaveVaultTxCompleteDelayMs(0);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __test_setSaveVaultTxCompleteDelayMs(0);
  });

  it("persists a new vault password submitted during an in-flight restore", async () => {
    const onDisk = entry("old", "Old", "pw-old");
    const restored = entry("restored", "Restored", "pw-restored");
    const submitted = entry("new", "Submitted", "pw-new");

    await saveVaultBlob(
      await sealVault(master, sealVaultPayloadShape([onDisk], messenger)),
    );

    let memory: VaultMemorySnapshot = { entries: [onDisk], messenger };
    const backupJson = await sealVault(
      master,
      sealVaultPayloadShape([restored], messenger),
    );
    const lifecycle = beginVaultLifecycle();
    const vaultSession = currentVaultLockGeneration();

    const originalOpenVault = vaultModule.openVault;
    vi.spyOn(vaultModule, "openVault").mockImplementation(async (passphrase, blob) => {
      if (blob === backupJson) {
        return { entries: [restored], messenger };
      }
      return originalOpenVault(passphrase, blob);
    });
    __test_setSaveVaultTxCompleteDelayMs(120);

    const restorePromise = restoreVaultBackupFromFile({
      confirmReplace: () => true,
      masterPassphrase: master,
      backupJson,
      fileSizeBytes: 4096,
      lifecycle,
      readMemory: () => memory,
      applyMemory: (snapshot) => {
        memory = snapshot;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const passwordPromise = runVaultSessionMutation(vaultSession, async () => {
      memory = {
        entries: [...memory.entries, submitted],
        messenger,
      };
      await commitVaultPayloadToDisk({
        masterPassphrase: master,
        entries: memory.entries,
        messenger: memory.messenger,
      });
    });

    await Promise.all([restorePromise, passwordPromise]);
    await drainVaultWriteQueue();

    const blob = await loadVaultBlob();
    expect(blob).not.toBeNull();
    const opened = await openVault(master, blob!);
    expect(opened.entries.map((e) => e.label).sort()).toEqual(["Restored", "Submitted"]);

    expect(memory.entries.map((e) => e.label).sort()).toEqual(["Restored", "Submitted"]);
    expect(opened.entries.find((e) => e.id === "new")?.password).toBe("pw-new");
  }, 120_000);

  it("persists a Messenger contact submitted during an in-flight restore", async () => {
    const onDisk = entry("old", "Old", "pw-old");
    const restored = entry("restored", "Restored", "pw-restored");

    await saveVaultBlob(
      await sealVault(master, sealVaultPayloadShape([onDisk], messenger)),
    );

    let memory: VaultMemorySnapshot = { entries: [onDisk], messenger };
    const controller = new MessengerController(memory.messenger);
    const backupJson = await sealVault(
      master,
      sealVaultPayloadShape([restored], { ...messenger, contacts: [] }),
    );
    const lifecycle = beginVaultLifecycle();
    const vaultSession = currentVaultLockGeneration();

    const originalOpenVault = vaultModule.openVault;
    vi.spyOn(vaultModule, "openVault").mockImplementation(async (passphrase, blob) => {
      if (blob === backupJson) {
        return {
          entries: [restored],
          messenger: { ...messenger, contacts: [] },
        };
      }
      return originalOpenVault(passphrase, blob);
    });
    __test_setSaveVaultTxCompleteDelayMs(120);

    const restorePromise = restoreVaultBackupFromFile({
      confirmReplace: () => true,
      masterPassphrase: master,
      backupJson,
      fileSizeBytes: 4096,
      lifecycle,
      readMemory: () => ({
        entries: memory.entries,
        messenger: controller.state,
      }),
      applyMemory: (snapshot) => {
        memory = snapshot;
        controller.replaceState(snapshot.messenger);
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const contactPromise = persistMessengerChange({
      vaultSession,
      mutateAndCommit: async () => {
        controller.upsertContact({
          displayName: "Alice",
          notes: "",
          password: "contact-pw",
        });
        memory = {
          entries: memory.entries,
          messenger: controller.state,
        };
        await commitVaultPayloadToDisk({
          masterPassphrase: master,
          entries: memory.entries,
          messenger: memory.messenger,
        });
      },
      setStatus: () => {},
      successMessage: "Contact saved in the encrypted vault.",
    });

    const [contactSaved] = await Promise.all([
      contactPromise,
      restorePromise,
    ]);
    await drainVaultWriteQueue();

    expect(contactSaved.saved).toBe(true);
    const blob = await loadVaultBlob();
    const opened = await openVault(master, blob!);
    expect(opened.messenger.contacts).toHaveLength(1);
    expect(opened.messenger.contacts[0]?.displayName).toBe("Alice");
    expect(controller.state.contacts[0]?.displayName).toBe("Alice");
  }, 120_000);

  it("allows immediate vault lock while restore is queued without blocking on the operation queue", async () => {
    const restored = entry("restored", "Restored", "pw-restored");
    const backupJson = await sealVault(
      master,
      sealVaultPayloadShape([restored], messenger),
    );
    let memory: VaultMemorySnapshot = { entries: [], messenger };
    const lifecycle = beginVaultLifecycle();
    const sessionBeforeLock = currentVaultLockGeneration();

    vi.spyOn(vaultModule, "openVault").mockResolvedValue({
      entries: [restored],
      messenger,
    });
    vi.spyOn(vaultModule, "sealVault").mockResolvedValue(backupJson);
    __test_setSaveVaultTxCompleteDelayMs(80);

    const restorePromise = restoreVaultBackupFromFile({
      confirmReplace: () => true,
      masterPassphrase: master,
      backupJson,
      fileSizeBytes: 4096,
      lifecycle,
      readMemory: () => memory,
      applyMemory: (snapshot) => {
        memory = snapshot;
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    bumpVaultLockGeneration();
    memory = { entries: [], messenger };

    await expect(restorePromise).rejects.toThrow();
    expect(memory.entries).toHaveLength(0);

    let mutationRejected = false;
    const mutation = runVaultSessionMutation(sessionBeforeLock, async () => {
      memory.entries = [entry("late", "Late", "pw-late")];
      await commitVaultPayloadToDisk({
        masterPassphrase: master,
        entries: memory.entries,
        messenger,
      });
    }).catch(() => {
      mutationRejected = true;
    });

    await mutation;
    expect(mutationRejected).toBe(true);
    await drainVaultWriteQueue();
  }, 60_000);
});