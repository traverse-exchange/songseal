import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshStorage, injectStorageFault, type StorageFault } from "./helpers/storage-faults";

const MASTER = "storage-fault-master";
const KINDS = ["inbox", "outbox"] as const;

/** Every module fresh, as after starting the app again. */
async function startApp() {
  vi.resetModules();
  const blobs = await import("../src/lib/messenger/blob-store");
  const { MessengerController } = await import("../src/lib/messenger/controller");
  const { cloneMessengerState } = await import("../src/lib/messenger/memory");
  const { persistMessengerChange } = await import("../src/lib/messenger-ui-persist");
  const { commitVaultPayloadToDisk } = await import("../src/lib/vault-session-mutation");
  const { currentVaultLockGeneration } = await import("../src/lib/vault-session");
  const { beginVaultLifecycle } = await import("../src/lib/vault-lifecycle");
  const vault = await import("../src/lib/vault");
  const flow = await import("../src/lib/vault-unlock-flow");
  type Ctx = Parameters<Parameters<typeof persistMessengerChange>[0]["mutateAndCommit"]>[0];

  const controller = new MessengerController();
  const session = currentVaultLockGeneration();
  const commit = () =>
    commitVaultPayloadToDisk({ masterPassphrase: MASTER, entries: [], messenger: controller.state });
  const change = (mutate: (ctx: Ctx) => Promise<void> | void) =>
    persistMessengerChange({
      vaultSession: session,
      mutateAndCommit: async (ctx) => {
        const before = cloneMessengerState(controller.state);
        ctx.registerMemoryRollback(() => controller.replaceState(before));
        await mutate(ctx);
        await commit();
      },
      setStatus: () => {},
      successMessage: "ok",
    });

  return {
    blobs,
    controller,
    vault,
    commit,
    unlock: async () =>
      (
        await flow.unlockExistingVaultFromDisk(MASTER, beginVaultLifecycle(), (snapshot) =>
          controller.replaceState(snapshot.messenger),
        )
      ).audioCheck,
    importSong: (name: string) =>
      change(async (ctx) => {
        const meta = await controller.importInboxFile(song(name), null, session);
        ctx.registerOrphanAttachmentIfReverted("inbox", meta.id);
      }),
    deleteSong: (name: string) =>
      change((ctx) => {
        const { id } = controller.state.inbox.find((item) => item.filename === name)!;
        controller.removeInboxItemMetadata(id);
        ctx.schedulePostCommitAttachmentPurge(() => controller.purgeInboxAttachmentBlob(id, session));
      }),
    putBack: (name: string) =>
      change(() => {
        const found = controller.listSetAside().find((entry) => entry.item.filename === name)!;
        controller.putBackSetAside(found.kind, found.item.id);
      }),
    restore: async (backup: unknown) =>
      flow.restoreVaultBackupFromFile({
        masterPassphrase: MASTER,
        backupJson: backup as never,
        fileSizeBytes: 4096,
        lifecycle: beginVaultLifecycle(),
        readMemory: () => ({ entries: [], messenger: controller.state }),
        applyMemory: (snapshot) => controller.replaceState(snapshot.messenger),
        confirmReplace: () => true,
      }),
  };
}

type App = Awaited<ReturnType<typeof startApp>>;

/** Audio that names itself, so a mixed-up or damaged song is noticed. */
function song(name: string): File {
  return new File([`RIFF audio of ${name}`], name, { type: "audio/wav" });
}

/** Every song the user can still reach, with its bytes checked. */
async function reachable(app: App): Promise<Record<"listed" | "setAside", string[]>> {
  const { state } = app.controller;
  const text = async (kind: "inbox" | "outbox", id: string) =>
    (await app.blobs.getMessengerBlob(kind, id))?.text();
  const listed = [];
  for (const kind of KINDS) {
    for (const item of state[kind]) {
      expect(item.audioMissing, `${item.filename} lost its audio`).toBeUndefined();
      expect(await text(kind, item.id)).toBe(`RIFF audio of ${item.filename}`);
      listed.push(item.filename);
    }
  }
  const setAside = [];
  for (const { kind, item } of app.controller.listSetAside()) {
    setAside.push(((await text(kind, item.id)) ?? "").replace("RIFF audio of ", ""));
  }
  return { listed: listed.sort(), setAside: setAside.sort() };
}

/** An open vault holding "kept.wav" and "newer.wav", and an older backup that lists only "kept.wav". */
async function openVaultWithSongs() {
  const app = await startApp();
  await app.commit();
  await app.importSong("kept.wav");
  const backup = await app.vault.loadVaultBlob();
  await app.importSong("newer.wav");
  return { app, backup };
}

const operations = {
  "importing a song": {
    writes: 2,
    run: (app: App) => app.importSong("extra.wav"),
  },
  "deleting a song": {
    writes: 2,
    run: (app: App) => app.deleteSong("newer.wav"),
  },
  "restoring an older backup": {
    writes: 1,
    run: (app: App, backup: unknown) => app.restore(backup),
  },
};

beforeEach(freshStorage);
afterEach(() => vi.restoreAllMocks());

for (const [name, { writes, run }] of Object.entries(operations)) {
  describe(name, () => {
    it(`makes ${writes} write(s), so the faults below cover each one`, async () => {
      const { app, backup } = await openVaultWithSongs();
      const counter = injectStorageFault(null);
      await run(app, backup);
      counter.restore();
      expect(counter.writes()).toBe(writes);
    }, 60_000);

    for (let at = 1; at <= writes; at += 1) {
      for (const fault of ["killed-before", "killed-after"] satisfies StorageFault[]) {
        it(`keeps every other song when the app is ${fault.replace("-", " ")} write ${at}`, async () => {
          const { app, backup } = await openVaultWithSongs();
          const injected = injectStorageFault(fault, at);
          run(app, backup).catch(() => {});
          expect(await injected.death).toBe("killed");
          injected.restore();

          const again = await startApp();
          await again.unlock();
          const { listed, setAside } = await reachable(again);
          expect(listed).toContain("kept.wav");
          if (name !== "deleting a song") expect([...listed, ...setAside]).toContain("newer.wav");
          expect(setAside.filter((title) => title === "newer.wav")).toHaveLength(
            name === "restoring an older backup" && fault === "killed-after" ? 1 : 0,
          );

          // Nothing disappears later either, and what the vault says is final.
          await again.commit();
          const third = await startApp();
          expect(await third.unlock()).toEqual({ checked: true, missingAudio: 0, newlySetAside: 0 });
          expect(await reachable(third)).toEqual({ listed, setAside });
        }, 60_000);
      }

      it(`keeps every song and can still save when storage is full at write ${at}`, async () => {
        const { app, backup } = await openVaultWithSongs();
        const injected = injectStorageFault("full", at);
        const outcome = await run(app, backup).then(
          (result) => result,
          (error: unknown) => ({ saved: false, error }),
        );
        injected.restore();
        const deleteWasSaved = name === "deleting a song" && at === 2;
        expect(outcome).toMatchObject(
          deleteWasSaved
            ? { saved: true, attachmentCleanupWarning: expect.any(String) }
            : { saved: false, error: { message: expect.stringMatching(/storage is full/) } },
        );
        const listed = deleteWasSaved ? ["kept.wav"] : ["kept.wav", "newer.wav"];
        expect(await reachable(app)).toEqual({ listed, setAside: [] });

        expect(await app.importSong("after.wav")).toMatchObject({ saved: true });
        const again = await startApp();
        await again.unlock();
        expect(await reachable(again)).toEqual({ listed: ["after.wav", ...listed], setAside: [] });
        expect(await again.blobs.countMessengerBlobs("inbox")).toBe(listed.length + 1);
      }, 60_000);
    }
  });
}

describe("a vault that does not match the audio", () => {
  it("keeps songs a stale vault does not list, and lets the user put them back", async () => {
    const { app, backup } = await openVaultWithSongs();
    await app.vault.saveVaultBlob(backup!);
    const again = await startApp();
    expect(await again.unlock()).toEqual({ checked: true, missingAudio: 0, newlySetAside: 1 });
    expect(await reachable(again)).toEqual({ listed: ["kept.wav"], setAside: ["newer.wav"] });
    const [found] = again.controller.listSetAside();
    expect(found).toMatchObject({ reason: "unlisted", item: { sizeBytes: song("newer.wav").size } });
    expect(await again.putBack(found!.item.filename)).toMatchObject({ saved: true });
    expect(again.controller.state.inbox).toHaveLength(2);
    expect(again.controller.listSetAside()).toEqual([]);
  }, 60_000);

  it("returns every song, with its name, by restoring the older backup and then the newer one", async () => {
    const { app, backup } = await openVaultWithSongs();
    const newer = await app.vault.loadVaultBlob();
    expect(await app.restore(backup)).toEqual({ restored: true, songsWithoutAudio: 0 });
    expect(app.controller.listSetAside()).toMatchObject([{ reason: "replaced", item: { filename: "newer.wav" } }]);
    expect(await app.restore(newer)).toEqual({ restored: true, songsWithoutAudio: 0 });
    expect(await reachable(app)).toEqual({ listed: ["kept.wav", "newer.wav"], setAside: [] });
  }, 60_000);

  it("ignores a deletion recorded in an old backup when the user has since put the song back", async () => {
    const { app } = await openVaultWithSongs();
    const { id } = app.controller.state.inbox.find((item) => item.filename === "newer.wav")!;
    const { sealVaultPayloadShape } = await import("../src/lib/vault-payload");
    const { cloneMessengerState } = await import("../src/lib/messenger/memory");
    const old = cloneMessengerState(app.controller.state);
    const [item] = old.inbox.filter((row) => row.id === id);
    old.inbox = old.inbox.filter((row) => row.id !== id);
    old.setAside = [{ kind: "inbox", reason: "deleted", at: 1, item: item! }];
    await app.restore(await app.vault.sealVault(MASTER, sealVaultPayloadShape([], old)));
    expect(await reachable(app)).toEqual({ listed: ["kept.wav"], setAside: ["newer.wav"] });
  }, 60_000);

  it("opens when one song cannot be read, and changes nothing when the audio cannot be listed", async () => {
    const { app, backup } = await openVaultWithSongs();
    await app.vault.saveVaultBlob(backup!);
    const { IDBObjectStore } = await import("fake-indexeddb");
    const unreadable = () => {
      throw new DOMException("Data lost due to missing file.", "NotReadableError");
    };
    const realGet = IDBObjectStore.prototype.get;
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function (this: { name: string }, ...args) {
      return this.name === "vault" ? realGet.apply(this as never, args) : unreadable();
    });
    const again = await startApp();
    expect(await again.unlock()).toEqual({ checked: true, missingAudio: 0, newlySetAside: 1 });
    expect(again.controller.listSetAside()[0]!.item.sizeBytes).toBe(0);

    vi.spyOn(IDBObjectStore.prototype, "getAllKeys").mockImplementation(unreadable);
    const third = await startApp();
    expect(await third.unlock()).toEqual({ checked: false, missingAudio: 0, newlySetAside: 0 });
    expect(third.controller.state.inbox).toHaveLength(1);
    expect(third.controller.state.inbox[0]!.audioMissing).toBeUndefined();
    vi.restoreAllMocks();
    expect(await third.blobs.countMessengerBlobs("inbox")).toBe(2);
  }, 60_000);

  it("does not read audio to check that it exists", async () => {
    await openVaultWithSongs();
    const { IDBObjectStore } = await import("fake-indexeddb");
    const again = await startApp();
    const get = vi.spyOn(IDBObjectStore.prototype, "get");
    await again.unlock();
    expect(get.mock.contexts.map((store) => (store as { name: string }).name)).toEqual(["vault"]);
  }, 60_000);

  it("keeps rows whose audio is gone until the user removes them", async () => {
    const { app } = await openVaultWithSongs();
    await app.blobs.wipeMessengerBlobStore();
    const again = await startApp();
    expect(await again.unlock()).toEqual({ checked: true, missingAudio: 2, newlySetAside: 0 });
    expect(again.controller.state.inbox.map((item) => item.audioMissing)).toEqual([true, true]);
    expect(again.controller.removeRowsWithoutAudio()).toBe(2);
    expect(again.controller.state.inbox).toEqual([]);
  }, 60_000);

  it("never replaces stored audio", async () => {
    const { blobs } = await startApp();
    await blobs.putMessengerBlob("inbox", "same", song("first.wav"));
    await expect(blobs.putMessengerBlob("inbox", "same", song("second.wav"))).rejects.toMatchObject({
      name: "ConstraintError",
    });
    expect(await (await blobs.getMessengerBlob("inbox", "same"))!.text()).toBe("RIFF audio of first.wav");
  });
});

describe("storage limits", () => {
  const withEstimate = (estimate: () => Promise<StorageEstimate>) =>
    vi.stubGlobal("navigator", { storage: { estimate, persisted: async () => true } });
  afterEach(() => vi.unstubAllGlobals());

  it("refuses a song that would not leave room to save the vault, and stores nothing", async () => {
    withEstimate(async () => ({ quota: 100 * 1024 * 1024, usage: 90 * 1024 * 1024 }));
    const app = await startApp();
    expect(await app.importSong("big.wav")).toMatchObject({
      saved: false,
      error: { name: "StorageFullError", message: expect.stringMatching(/Not enough storage/) },
    });
    expect(await app.blobs.countMessengerBlobs("inbox")).toBe(0);
  });

  it("still stores songs when the browser gives no usable estimate", async () => {
    for (const estimate of [async () => ({}), () => Promise.reject(new Error("blocked"))]) {
      withEstimate(estimate);
      const app = await startApp();
      expect(await app.importSong("song.wav")).toMatchObject({ saved: true });
    }
  }, 60_000);

  it("accepts only whole, positive sizes and totals", async () => {
    const limits = await import("../src/lib/messenger/limits");
    for (const size of [Number.NaN, Infinity, -1, 0, 1.5, 2 ** 53]) {
      expect(() => limits.assertMessengerAttachmentSize(size), String(size)).toThrow();
    }
    expect(() => limits.assertMessengerAggregateAttachmentBytes(Number.NaN, 1)).toThrow();
    expect(() =>
      limits.assertMessengerAggregateAttachmentBytes(limits.MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES, 1),
    ).toThrow(/storage is full/);
  });
});

describe("vault contents", () => {
  it("marks a vault with set-aside songs as newer, so older builds do not delete them", async () => {
    const { sealVaultPayloadShape, parseVaultPayload } = await import("../src/lib/vault-payload");
    const { defaultMessengerState } = await import("../src/lib/messenger/defaults");
    const item = { id: "a", filename: "a.wav", sizeBytes: 4, importedAt: 1, contactId: null, status: "sealed" as const };
    const shape = (reason?: "deleted" | "replaced") =>
      sealVaultPayloadShape([], {
        ...defaultMessengerState(),
        ...(reason ? { setAside: [{ kind: "inbox" as const, reason, at: 1, item }] } : {}),
      });
    expect(shape().schemaVersion).toBe(2);
    expect(shape("deleted").schemaVersion).toBe(2);
    expect(shape("replaced").schemaVersion).toBe(3);
    expect(parseVaultPayload(shape("replaced"))).toEqual(shape("replaced"));
  });

  it("repairs sizes, dates and ids, and changes nothing when read again", async () => {
    const { parseVaultPayload } = await import("../src/lib/vault-payload");
    const rows = [
      { id: "same", sizeBytes: -5, importedAt: "x" },
      { id: "same", sizeBytes: "x", importedAt: null },
      { id: "", sizeBytes: 1e999, importedAt: -1 },
      { id: "huge", sizeBytes: 2 ** 40, importedAt: 5 },
    ];
    const first = parseVaultPayload({ entries: [{ id: "" }, { id: [] }], messenger: { inbox: rows } });
    const { inbox } = first.messenger;
    expect(inbox.map((row) => row.sizeBytes)).toEqual([0, 0, 0, 0]);
    expect(inbox.every((row) => Number.isFinite(row.importedAt) && row.importedAt >= 0)).toBe(true);
    expect(new Set(inbox.map((row) => row.id)).size).toBe(4);
    expect(inbox.every((row) => row.id !== "")).toBe(true);
    expect(new Set(first.entries.map((entry) => entry.id).filter(Boolean)).size).toBe(2);
    expect(parseVaultPayload(JSON.parse(JSON.stringify(first)))).toEqual(first);
  });
});
