import "fake-indexeddb/auto";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  listMessengerBlobIds,
  putMessengerBlob,
} from "../src/lib/messenger/blob-store";
import { MessengerController } from "../src/lib/messenger/controller";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import { clearMessengerMemory, cloneMessengerState } from "../src/lib/messenger/memory";
import { reconcileMessengerAttachments } from "../src/lib/messenger/reconcile";
import type { InboxItemMeta, MessengerState, OutboxItemMeta } from "../src/lib/messenger/types";
import { saveVaultBlob, sealVault } from "../src/lib/vault";
import { beginVaultLifecycle } from "../src/lib/vault-lifecycle";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import {
  assertVaultSessionActive,
  bumpVaultLockGeneration,
  currentVaultLockGeneration,
} from "../src/lib/vault-session";
import {
  createNewVaultOnDevice,
  unlockExistingVaultFromDisk,
} from "../src/lib/vault-unlock-flow";

const MASTER = "storage-audit-master";
const audio = (bytes: number) => new Blob([new Uint8Array(bytes)], { type: "audio/wav" });
const received = (id: string, sizeBytes = 4): InboxItemMeta => ({
  id,
  filename: `${id}.wav`,
  sizeBytes,
  importedAt: 1,
  contactId: null,
  status: "sealed",
});
const prepared = (id: string, sizeBytes = 4): OutboxItemMeta => ({
  id,
  filename: `${id}.wav`,
  sizeBytes,
  createdAt: 1,
  contactId: null,
  markedSent: false,
});
const entry = (id: string) => ({ id, label: id, password: "pw", note: "", createdAt: 1 });
const saveVault = async (messenger: MessengerState) =>
  saveVaultBlob(await sealVault(MASTER, sealVaultPayloadShape([], messenger)));
const unlock = () => unlockExistingVaultFromDisk(MASTER, beginVaultLifecycle(), () => {});

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  bumpVaultLockGeneration();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("an inbox and an outbox song with the same id", () => {
  it("each keep their own size", async () => {
    await putMessengerBlob("inbox", "same", audio(10));
    await putMessengerBlob("outbox", "same", audio(20));
    for (const [inboxSize, outboxSize] of [[0, 20], [10, 0], [0, 0]] as const) {
      const state = { ...defaultMessengerState(), inbox: [received("same", inboxSize)], outbox: [prepared("same", outboxSize)] };
      await reconcileMessengerAttachments(state);
      expect([state.inbox[0]!.sizeBytes, state.outbox[0]!.sizeBytes]).toEqual([10, 20]);
    }
  });

  it("are deleted, set aside and restored separately", async () => {
    const session = currentVaultLockGeneration();
    await putMessengerBlob("inbox", "same", audio(10));
    await putMessengerBlob("outbox", "same", audio(20));
    const controller = new MessengerController({
      ...defaultMessengerState(),
      inbox: [received("same", 10)],
      outbox: [prepared("same", 20)],
    });
    await controller.deleteInboxItem("same", session);
    expect(await listMessengerBlobIds("inbox")).toEqual([]);
    expect(await listMessengerBlobIds("outbox")).toEqual(["same"]);
    expect(controller.state.outbox).toHaveLength(1);

    await putMessengerBlob("inbox", "same", audio(10));
    const state = { ...defaultMessengerState(), outbox: [prepared("same", 20)] };
    expect(await reconcileMessengerAttachments(state)).toMatchObject({ missingAudio: 0, newlySetAside: 1 });
    expect(state).toMatchObject({ setAside: [{ kind: "inbox", item: { id: "same", sizeBytes: 10 } }] });
  });
});

describe("locking while the songs are being checked", () => {
  /** Lock when the first deletion starts, the way the app does: end the session, then empty the state in place. */
  function lockDuringFirstDeletion(state?: MessengerState) {
    const remove = IDBObjectStore.prototype.delete;
    return vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementationOnce(function (this: IDBObjectStore, key) {
      bumpVaultLockGeneration();
      if (state) clearMessengerMemory(state);
      return remove.call(this, key);
    });
  }

  it("stops at once: no more deletions, no audio read, nothing written to the emptied state", async () => {
    for (const id of ["listed", "gone-1", "gone-2"]) await putMessengerBlob("inbox", id, audio(4));
    const state: MessengerState = {
      ...defaultMessengerState(),
      inbox: [received("listed")],
      setAside: ["gone-1", "gone-2"].map((id) => ({ kind: "inbox", reason: "deleted", at: 1, item: received(id) })),
    };
    const session = currentVaultLockGeneration();
    const get = vi.spyOn(IDBObjectStore.prototype, "get");
    lockDuringFirstDeletion(state);
    await expect(
      reconcileMessengerAttachments(state, () => assertVaultSessionActive(session)),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(get).not.toHaveBeenCalled();
    expect(await listMessengerBlobIds("inbox")).toEqual(["gone-2", "listed"]);
    expect(state).toEqual(defaultMessengerState());
  });

  it("never deletes a listed song, even if it also has an old deletion note", async () => {
    for (const id of ["gone", "listed"]) await putMessengerBlob("inbox", id, audio(4));
    const state: MessengerState = {
      ...defaultMessengerState(),
      inbox: [received("listed")],
      setAside: ["gone", "listed"].map((id) => ({ kind: "inbox", reason: "deleted", at: 1, item: received(id) })),
    };
    lockDuringFirstDeletion(state);
    await reconcileMessengerAttachments(state).catch(() => {});
    expect(await listMessengerBlobIds("inbox")).toContain("listed");
  });

  it("does not hand over the decrypted vault when the songs could not be listed either", async () => {
    await saveVault(defaultMessengerState());
    const open = indexedDB.open.bind(indexedDB);
    vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
      if (name !== "songseal-messenger-blobs") return open(name, version);
      bumpVaultLockGeneration();
      throw new Error("unavailable");
    });
    const applyMemory = vi.fn();
    await expect(
      unlockExistingVaultFromDisk(MASTER, beginVaultLifecycle(), applyMemory),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(applyMemory).not.toHaveBeenCalled();
  });

  it("finishes the remaining deletions at the next unlock", async () => {
    for (const id of ["gone-1", "gone-2", "kept"]) await putMessengerBlob("outbox", id, audio(4));
    await saveVault({
      ...defaultMessengerState(),
      outbox: [prepared("kept")],
      setAside: ["gone-1", "gone-2"].map((id) => ({ kind: "outbox", reason: "deleted", at: 1, item: prepared(id) })),
    });
    lockDuringFirstDeletion();
    await expect(unlock()).rejects.toMatchObject({ name: "AbortError" });
    expect(await listMessengerBlobIds("outbox")).toEqual(["gone-2", "kept"]);
    expect((await unlock()).audioCheck).toEqual({ checked: true, missingAudio: 0, newlySetAside: 0 });
    expect(await listMessengerBlobIds("outbox")).toEqual(["kept"]);
  });
});

describe("older and lost vaults", () => {
  it.each([
    ["a list of passwords from before Messenger", [entry("password")]],
    ["a version 1 vault without Messenger", { entries: [entry("password")] }],
    ["a version 2 vault without a set-aside list", { schemaVersion: 2, entries: [entry("password")], messenger: {} }],
  ])("keeps songs that %s does not list", async (_, contents) => {
    await putMessengerBlob("inbox", "song", audio(4));
    await saveVaultBlob(await sealVault(MASTER, contents as never));
    const opened = await unlock();
    expect(opened.entries).toMatchObject([{ id: "password" }]);
    expect(opened.messenger.setAside).toMatchObject([{ kind: "inbox", reason: "unlisted", item: { id: "song" } }]);
    expect(await listMessengerBlobIds("inbox")).toEqual(["song"]);
  });

  it("keeps songs when the vault itself was lost and a new one is created", async () => {
    await putMessengerBlob("outbox", "song", audio(4));
    await createNewVaultOnDevice(MASTER, defaultMessengerState());
    expect((await unlock()).messenger.setAside).toMatchObject([{ kind: "outbox", item: { id: "song" } }]);
    expect(await listMessengerBlobIds("outbox")).toEqual(["song"]);
  });
});

describe("checking the songs twice", () => {
  it("changes nothing the second time", async () => {
    for (const id of ["listed", "unlisted", "gone", "replaced"]) await putMessengerBlob("inbox", id, audio(4));
    const state: MessengerState = {
      ...defaultMessengerState(),
      inbox: [received("listed", 0), received("missing")],
      setAside: [
        { kind: "inbox", reason: "deleted", at: 1, item: received("gone") },
        { kind: "inbox", reason: "replaced", at: 1, item: received("replaced") },
        { kind: "inbox", reason: "replaced", at: 1, item: received("audio-gone") },
      ],
    };
    await reconcileMessengerAttachments(state);
    const once = cloneMessengerState(state);
    const audioOnce = await listMessengerBlobIds("inbox");
    expect(await reconcileMessengerAttachments(state)).toEqual({ checked: true, missingAudio: 1, newlySetAside: 0 });
    expect(state).toEqual(once);
    expect(await listMessengerBlobIds("inbox")).toEqual(audioOnce);
    expect(audioOnce).toEqual(["listed", "replaced", "unlisted"]);
  });
});
