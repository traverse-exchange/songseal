/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as cryptoModule from "../src/lib/crypto";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import { beginVaultLifecycle } from "../src/lib/vault-lifecycle";
import {
  drainVaultWriteQueue,
  runSerializedVaultPersist,
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
} from "../src/lib/vault-persist";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import {
  bumpVaultLockGeneration,
  currentVaultLockGeneration,
} from "../src/lib/vault-session";
import {
  restoreVaultBackupFromFile,
  unlockExistingVaultFromDisk,
  type VaultMemorySnapshot,
} from "../src/lib/vault-unlock-flow";
import {
  __test_setSaveVaultTxCompleteDelayMs,
  loadVaultBlob,
  openVault,
  saveVaultBlob,
  sealVault,
  type VaultBlob,
  type VaultEntry,
} from "../src/lib/vault";
import * as vaultModule from "../src/lib/vault";

async function expectDiskMatchesMemory(
  master: string,
  memory: VaultMemorySnapshot,
): Promise<void> {
  const blob = await loadVaultBlob();
  expect(blob).not.toBeNull();
  const opened = await openVault(master, blob!);
  expect(opened.entries).toHaveLength(memory.entries.length);
  for (const entry of memory.entries) {
    const onDisk = opened.entries.find((candidate) => candidate.id === entry.id);
    expect(onDisk?.label).toBe(entry.label);
    expect(onDisk?.password).toBe(entry.password);
  }
}

function entry(id: string, label: string, password: string): VaultEntry {
  return { id, label, password, note: "", createdAt: 1 };
}

describe("vault operation ordering (restore · save · unlock · lock)", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    bumpVaultLockGeneration();
    __test_setSaveVaultTxCompleteDelayMs(0);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __test_setSaveVaultTxCompleteDelayMs(0);
  });

  it("does not let a stale ordinary save overwrite a concurrent backup restore on disk", async () => {
    const master = "restore-vs-save";
    const messenger = defaultMessengerState();
    const onDiskOnly = entry("disk", "OnDisk", "pw-disk");
    const backupOnly = entry("backup", "FromBackup", "pw-backup");
    const staleLocal = entry("stale", "StaleLocal", "pw-stale");

    await saveVaultBlob(
      await sealVault(master, sealVaultPayloadShape([onDiskOnly], messenger)),
    );

    let memory: VaultMemorySnapshot = {
      entries: [onDiskOnly, staleLocal],
      messenger,
    };

    const backupJson = await sealVault(
      master,
      sealVaultPayloadShape([backupOnly], messenger),
    );
    const lifecycle = beginVaultLifecycle();
    const generation = currentVaultLockGeneration();

    let persistCalls = 0;
    const originalDerive = cryptoModule.deriveBitsFromPassword;
    vi.spyOn(cryptoModule, "deriveBitsFromPassword").mockImplementation(async (...args) => {
      persistCalls += 1;
      if (persistCalls === 1) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return originalDerive(...args);
    });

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

    const savePromise = runSerializedVaultPersist(generation, async () => {
      const snap = sealVaultPayloadShape([...memory.entries], memory.messenger);
      return sealVault(master, snap);
    });

    await Promise.all([restorePromise, savePromise]);
    await drainVaultWriteQueue();

    memory = { entries: [backupOnly], messenger };
    await expectDiskMatchesMemory(master, memory);
    expect(memory.entries.some((e) => e.id === "stale")).toBe(false);
  }, 120_000);

  it("leaves disk and memory aligned when restore runs after a stale save attempt in the queue", async () => {
    const master = "save-then-restore";
    const messenger = defaultMessengerState();
    const diskEntry = entry("disk", "Disk", "pw-d");
    const backupEntry = entry("bak", "Backup", "pw-b");

    await saveVaultBlob(
      await sealVault(master, sealVaultPayloadShape([diskEntry], messenger)),
    );

    let memory: VaultMemorySnapshot = {
      entries: [diskEntry, entry("local", "LocalOnly", "pw-l")],
      messenger,
    };
    const generation = currentVaultLockGeneration();
    const backupJson = await sealVault(
      master,
      sealVaultPayloadShape([backupEntry], messenger),
    );

    await runSerializedVaultPersist(generation, async () =>
      sealVault(master, sealVaultPayloadShape(memory.entries, memory.messenger)),
    );

    const lifecycle = beginVaultLifecycle();
    await restoreVaultBackupFromFile({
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

    await expectDiskMatchesMemory(master, memory);
    expect(memory.entries[0]?.label).toBe("Backup");
  }, 120_000);

  it("does not block a subsequent save after restore validation fails", async () => {
    const master = "fail-restore";
    const messenger = defaultMessengerState();
    const good = entry("good", "Good", "pw");
    await saveVaultBlob(
      await sealVault(master, sealVaultPayloadShape([good], messenger)),
    );

    let memory: VaultMemorySnapshot = { entries: [good], messenger };
    const lifecycle = beginVaultLifecycle();
    const badBackup: VaultBlob = {
      v: 1,
      kdf: "PBKDF2-SHA256",
      iterations: 1,
      salt: "c2FsdA==",
      iv: "aXY=",
      ciphertext: "Y2lwaGVydGV4dA==",
    };

    await expect(
      restoreVaultBackupFromFile({
        confirmReplace: () => true,
        masterPassphrase: master,
        backupJson: badBackup,
        fileSizeBytes: 512,
        lifecycle,
        readMemory: () => memory,
        applyMemory: (snapshot) => {
          memory = snapshot;
        },
      }),
    ).rejects.toThrow();

    const updated = entry("next", "Next", "pw-next");
    memory = { entries: [good, updated], messenger };
    const generation = currentVaultLockGeneration();
    await runSerializedVaultPersist(generation, async () =>
      sealVault(master, sealVaultPayloadShape(memory.entries, memory.messenger)),
    );

    await expectDiskMatchesMemory(master, memory);
  }, 120_000);

  it("reports committed-but-locked on restore without applying plaintext to memory", async () => {
    const master = "lock-after-commit";
    const messenger = defaultMessengerState();
    const backupEntry = entry("secret", "Secret", "pw-secret");
    const backupJson = await sealVault(
      master,
      sealVaultPayloadShape([backupEntry], messenger),
    );
    let memory: VaultMemorySnapshot = { entries: [], messenger };
    const lifecycle = beginVaultLifecycle();

    vi.spyOn(vaultModule, "openVault").mockResolvedValue({
      entries: [backupEntry],
      messenger,
    });
    vi.spyOn(vaultModule, "sealVault").mockResolvedValue(backupJson);
    __test_setSaveVaultTxCompleteDelayMs(60);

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
    await new Promise((resolve) => setTimeout(resolve, 15));
    bumpVaultLockGeneration();
    await expect(restorePromise).rejects.toBeInstanceOf(
      VaultPersistCommittedButSessionEndedError,
    );
    expect(memory.entries).toHaveLength(0);
    const blob = await loadVaultBlob();
    expect(blob?.ciphertext).toBe(backupJson.ciphertext);
  }, 60_000);

  it("reports uncommitted ordinary save when locked before IndexedDB put", async () => {
    const master = "lock-before-put";
    const messenger = defaultMessengerState();
    const kept = entry("keep", "Keep", "pw-keep");
    const blob = await sealVault(master, sealVaultPayloadShape([kept], messenger));
    await saveVaultBlob(blob);
    const before = (await loadVaultBlob())!.ciphertext;

    const generation = currentVaultLockGeneration();
    bumpVaultLockGeneration();
    await expect(
      runSerializedVaultPersist(generation, async () =>
        sealVault(master, sealVaultPayloadShape([], messenger)),
      ),
    ).rejects.toBeInstanceOf(VaultPersistNotCommittedError);

    expect((await loadVaultBlob())!.ciphertext).toBe(before);
  }, 60_000);

  it("keeps unlock memory consistent with disk after overlapping unlock and save", async () => {
    const master = "unlock-save";
    const messenger = defaultMessengerState();
    const diskEntry = entry("disk", "Disk", "pw-d");
    await saveVaultBlob(
      await sealVault(master, sealVaultPayloadShape([diskEntry], messenger)),
    );

    let memory: VaultMemorySnapshot = { entries: [], messenger };
    const lifecycle = beginVaultLifecycle();
    const generation = currentVaultLockGeneration();

    const unlockPromise = unlockExistingVaultFromDisk(master, lifecycle, (snapshot) => {
      memory = snapshot;
    });

    const savePromise = runSerializedVaultPersist(generation, async () =>
      sealVault(master, sealVaultPayloadShape(memory.entries, memory.messenger)),
    );

    await Promise.all([unlockPromise, savePromise]);
    await drainVaultWriteQueue();

    await expectDiskMatchesMemory(master, memory);
  }, 120_000);
});