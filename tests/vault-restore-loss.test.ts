import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listMessengerBlobIds, putMessengerBlob } from "../src/lib/messenger/blob-store";
import { MessengerController } from "../src/lib/messenger/controller";
import { cloneMessengerState } from "../src/lib/messenger/memory";
import { saveVaultBlob, loadVaultBlob, openVault, sealVault } from "../src/lib/vault";
import { beginVaultLifecycle } from "../src/lib/vault-lifecycle";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import { bumpVaultLockGeneration, currentVaultLockGeneration } from "../src/lib/vault-session";
import { restoreVaultBackupFromFile, vaultRestoreLoss, type VaultMemorySnapshot } from "../src/lib/vault-unlock-flow";

const master = "restore-loss-master";
const wav = () => new Blob([new Uint8Array([82, 73, 70, 70])], { type: "audio/wav" });
const entry = (id: string) => ({ id, label: id, password: "pw", note: "", createdAt: 1 });

/** An open vault with two outbox songs, and an older backup that knows only the first. */
async function setup() {
  const controller = new MessengerController();
  await controller.addOutboxBlob(wav(), "first.wav", null, currentVaultLockGeneration());
  const backupState = cloneMessengerState(controller.state);
  await controller.addOutboxBlob(wav(), "second.wav", null, currentVaultLockGeneration());
  let memory: VaultMemorySnapshot = { entries: [entry("old"), entry("new")], messenger: controller.state };
  await saveVaultBlob(await sealVault(master, sealVaultPayloadShape(memory.entries, memory.messenger)));
  const backupJson = await sealVault(master, sealVaultPayloadShape([entry("old")], backupState));
  const restore = (confirmReplace: (loss: { songs: number; records: number; changed: number }) => boolean) =>
    restoreVaultBackupFromFile({
      masterPassphrase: master,
      backupJson,
      fileSizeBytes: 4096,
      lifecycle: beginVaultLifecycle(),
      readMemory: () => memory,
      applyMemory: (snapshot) => {
        memory = snapshot;
      },
      confirmReplace,
    });
  return { restore, memory: () => memory };
}

describe("restoring a backup over an open vault", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    bumpVaultLockGeneration();
  });

  it("changes nothing when the replacement is declined", async () => {
    const { restore, memory } = await setup();
    const confirmReplace = vi.fn().mockReturnValue(false);
    expect(await restore(confirmReplace)).toEqual({ restored: false });
    expect(confirmReplace).toHaveBeenCalledWith({ songs: 1, records: 1, changed: 0 });
    expect(await listMessengerBlobIds("outbox")).toHaveLength(2);
    expect(memory().entries).toHaveLength(2);
    expect((await openVault(master, (await loadVaultBlob())!)).entries).toHaveLength(2);
  }, 60_000);

  it("counts items whose contents changed since the backup", () => {
    const contact = (password: string) => ({ id: "c", displayName: "A", notes: "", password, createdAt: 1, updatedAt: 1 });
    const state = (password: string) => ({ ...new MessengerController().state, contacts: [contact(password)] });
    const current = { entries: [entry("same")], messenger: state("new") };
    const { id, ...rest } = entry("same");
    const backup = { entries: [{ ...rest, id }], messenger: state("old") };
    expect(vaultRestoreLoss(current, backup)).toEqual({ songs: 0, records: 0, changed: 1 });
    expect(vaultRestoreLoss(current, current)).toEqual({ songs: 0, records: 0, changed: 0 });
  });

  it("replaces the vault once confirmed, and sets aside songs the backup does not list", async () => {
    const { restore, memory } = await setup();
    expect(await restore(() => true)).toEqual({ restored: true, songsWithoutAudio: 0 });
    expect(await listMessengerBlobIds("outbox")).toHaveLength(2);
    expect(memory().messenger.setAside).toMatchObject([
      { kind: "outbox", reason: "replaced", item: { filename: "second.wav" } },
    ]);
    expect(memory().entries.map((item) => item.id)).toEqual(["old"]);
  }, 60_000);

  it("reports songs whose audio is not on this device", async () => {
    const { restore } = await setup();
    globalThis.indexedDB = new IDBFactory();
    expect(await restore(() => true)).toEqual({ restored: true, songsWithoutAudio: 1 });
  }, 60_000);
});

describe("opening a vault from a newer version", () => {
  it("asks for an update instead of blaming the passphrase", async () => {
    const payload = { ...sealVaultPayloadShape([], new MessengerController().state), schemaVersion: 99 };
    const blob = await sealVault(master, payload);
    await expect(openVault(master, blob)).rejects.toThrow(/newer Songseal version/);
    await expect(openVault("wrong", blob)).rejects.toThrow(/Check the master passphrase/);
  }, 60_000);
});
