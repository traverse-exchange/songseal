/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import {
  assertVaultLifecycleMayApplyMemory,
  beginVaultLifecycle,
  runVaultLifecycleExclusive,
  __test_currentVaultLifecycleSlot,
} from "../src/lib/vault-lifecycle";
import {
  restoreVaultBackupFromFile,
  unlockExistingVaultFromDisk,
} from "../src/lib/vault-unlock-flow";
import { bumpVaultLockGeneration, currentVaultLockGeneration } from "../src/lib/vault-session";
import {
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
} from "../src/lib/vault-persist";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import {
  __test_setSaveVaultTxCompleteDelayMs,
  openVault,
  saveVaultBlob,
  sealVault,
  type VaultBlob,
} from "../src/lib/vault";
import * as vaultModule from "../src/lib/vault";
import * as cryptoModule from "../src/lib/crypto";

describe("vault-unlock-flow lifecycle boundaries", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    bumpVaultLockGeneration();
    __test_setSaveVaultTxCompleteDelayMs(0);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __test_setSaveVaultTxCompleteDelayMs(0);
  });

  it("restore does not apply decrypted passwords after lock during IDB transaction completion", async () => {
    const master = "lifecycle-restore";
    const lifecycle = beginVaultLifecycle();
    const backup = await sealVault(
      master,
      sealVaultPayloadShape(
        [{ id: "s1", label: "secret", password: "leak-me", note: "", createdAt: 1 }],
        defaultMessengerState(),
      ),
    );
    let memory = {
      entries: [] as { id: string; label: string; password: string; note: string; createdAt: number }[],
      messenger: defaultMessengerState(),
    };
    const applySpy = vi.fn((snapshot: typeof memory) => {
      memory = snapshot;
    });
    __test_setSaveVaultTxCompleteDelayMs(60);
    vi.spyOn(vaultModule, "openVault").mockResolvedValue({
      entries: [{ id: "s1", label: "secret", password: "leak-me", note: "", createdAt: 1 }],
      messenger: defaultMessengerState(),
    });
    vi.spyOn(vaultModule, "sealVault").mockImplementation(
      async (): Promise<VaultBlob> => backup,
    );
    const restorePromise = restoreVaultBackupFromFile({
      confirmReplace: () => true,
      masterPassphrase: master,
      backupJson: backup,
      fileSizeBytes: 4096,
      lifecycle,
      readMemory: () => memory,
      applyMemory: applySpy,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    bumpVaultLockGeneration();
    await expect(restorePromise).rejects.toBeInstanceOf(
      VaultPersistCommittedButSessionEndedError,
    );
    expect(applySpy).not.toHaveBeenCalled();
    expect(memory.entries).toHaveLength(0);
    const onDisk = await vaultModule.loadVaultBlob();
    expect(onDisk).not.toBeNull();
    expect(onDisk!.ciphertext).toBe(backup.ciphertext);
    const opened = await openVault(master, onDisk!);
    expect(opened.entries[0]?.password).toBe("leak-me");
  }, 60_000);

  it("delayed unlock does not apply memory after lifecycle slot superseded", async () => {
    const master = "lifecycle-unlock";
    const seed = await sealVault(master, sealVaultPayloadShape([], defaultMessengerState()));
    await saveVaultBlob(seed);
    const lifecycle = beginVaultLifecycle();
    const originalDerive = cryptoModule.deriveBitsFromPassword;
    vi.spyOn(cryptoModule, "deriveBitsFromPassword").mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      beginVaultLifecycle();
      return originalDerive(...args);
    });
    const applySpy = vi.fn();
    await expect(
      unlockExistingVaultFromDisk(master, lifecycle, applySpy),
    ).rejects.toBeInstanceOf(VaultPersistNotCommittedError);
    expect(applySpy).not.toHaveBeenCalled();
  }, 60_000);

  it("concurrent lifecycle begins invalidate stale tickets before memory commit", async () => {
    const first = beginVaultLifecycle();
    const second = beginVaultLifecycle();
    expect(second.slot).toBeGreaterThan(first.slot);
    expect(__test_currentVaultLifecycleSlot()).toBe(second.slot);
    expect(() => assertVaultLifecycleMayApplyMemory(first)).toThrow(/superseded/);
    assertVaultLifecycleMayApplyMemory(second);
  });

  it("serialized lifecycle mutex prevents overlapping unlock commits", async () => {
    const order: string[] = [];
    const long = runVaultLifecycleExclusive(async () => {
      order.push("start-a");
      await new Promise((resolve) => setTimeout(resolve, 30));
      order.push("end-a");
    });
    const short = runVaultLifecycleExclusive(async () => {
      order.push("start-b");
      order.push("end-b");
    });
    await Promise.all([long, short]);
    expect(order).toEqual(["start-a", "end-a", "start-b", "end-b"]);
  });

  it("unlock applies memory only when session and slot remain valid", async () => {
    const master = "good-unlock";
    const blob = await sealVault(
      master,
      sealVaultPayloadShape(
        [{ id: "ok", label: "L", password: "pw", note: "", createdAt: 1 }],
        defaultMessengerState(),
      ),
    );
    await saveVaultBlob(blob);
    const lifecycle = beginVaultLifecycle();
    let applied = false;
    const snapshot = await unlockExistingVaultFromDisk(master, lifecycle, (next) => {
      applied = true;
      expect(next.entries[0]?.password).toBe("pw");
    });
    expect(applied).toBe(true);
    expect(snapshot.entries).toHaveLength(1);
    expect(currentVaultLockGeneration()).toBe(lifecycle.vaultSession);
    const opened = await openVault(master, blob);
    expect(opened.entries[0]?.password).toBe("pw");
  }, 60_000);
});