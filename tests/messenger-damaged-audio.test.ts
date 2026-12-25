import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteMessengerBlob, getMessengerBlob, listMessengerBlobIds, putMessengerBlob } from "../src/lib/messenger/blob-store";
import { MessengerController } from "../src/lib/messenger/controller";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import * as share from "../src/lib/messenger/share";
import { reconcileMessengerAttachments } from "../src/lib/messenger/reconcile";
import { StegoError } from "../src/lib/stego";
import { bumpVaultLockGeneration, currentVaultLockGeneration } from "../src/lib/vault-session";

const song = (...bytes: number[]) => new File([Uint8Array.from(bytes)], "song.wav", { type: "audio/wav" });
const session = () => currentVaultLockGeneration();
const wrongPassword = async () => {
  throw new StegoError("AUTH_FAILED", "no");
};

/** Change the stored bytes behind the vault's back, as a failing disk would. */
async function damage(kind: "inbox" | "outbox", id: string): Promise<void> {
  await deleteMessengerBlob(kind, id);
  await putMessengerBlob(kind, id, song(1, 2, 4));
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe("sharing an outbox song", () => {
  const saveWavFile = vi.fn(async () => true);
  const desktop = { isDesktop: true, saveWavFile } as never;

  it("asks first if the stored audio is damaged, and keeps it either way", async () => {
    const controller = new MessengerController();
    const { id } = await controller.addOutboxBlob(song(1, 2, 3), "song.wav", null, session());
    await damage("outbox", id);
    for (const [answer, saves] of [[false, 0], [true, 1]] as const) {
      saveWavFile.mockClear();
      const ask = vi.fn(() => answer);
      expect(await controller.shareOutboxItem(id, session(), desktop, ask)).toBe(answer);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(saveWavFile).toHaveBeenCalledTimes(saves);
      expect((await getMessengerBlob("outbox", id))?.size).toBe(3);
    }
  });

  it("does not ask when the audio is intact, or was stored before hashes were", async () => {
    const controller = new MessengerController();
    const { id } = await controller.addOutboxBlob(song(1, 2, 3), "song.wav", null, session());
    const ask = vi.fn(() => false);
    expect(await controller.shareOutboxItem(id, session(), desktop, ask)).toBe(true);
    delete controller.state.outbox[0]!.sha256;
    await damage("outbox", id);
    expect(await controller.shareOutboxItem(id, session(), desktop, ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("when the check itself fails", () => {
  /** Reading the stored audio a second time fails, as it can when memory runs out. */
  const failToRead = () => vi.spyOn(Blob.prototype, "arrayBuffer").mockRejectedValue(new Error("out of memory"));
  afterEach(() => vi.restoreAllMocks());

  it("still shares the song, without asking", async () => {
    const controller = new MessengerController();
    const { id } = await controller.addOutboxBlob(song(1, 2, 3), "song.wav", null, session());
    failToRead();
    const save = vi.spyOn(share, "shareOrSaveWavBlob").mockResolvedValue("saved");
    const ask = vi.fn(() => false);
    expect(await controller.shareOutboxItem(id, session(), null, ask)).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it("still says why decryption failed", async () => {
    const controller = new MessengerController(defaultMessengerState(), wrongPassword);
    const { id } = await controller.importInboxFile(song(1, 2, 3), null, session());
    failToRead();
    await expect(controller.decryptInboxItem(id, "pw", { vaultSession: session() })).rejects.toThrow("The password may be wrong");
  });
});

describe("opening an inbox song", () => {
  it("says so when the damage makes the file unreadable as a WAV", async () => {
    const controller = new MessengerController(defaultMessengerState(), async () => {
      throw new Error("Please upload the encoded WAV file.");
    });
    const { id } = await controller.importInboxFile(song(1, 2, 3), null, session());
    const open = () => controller.decryptInboxItem(id, "pw", { vaultSession: session() });
    await expect(open()).rejects.toThrow("Please upload the encoded WAV file.");
    await damage("inbox", id);
    await expect(open()).rejects.toThrow("stored audio has been damaged");
  });

  it("says so when decryption fails because the stored audio is damaged", async () => {
    const controller = new MessengerController(defaultMessengerState(), wrongPassword);
    const { id } = await controller.importInboxFile(song(1, 2, 3), null, session());
    const open = () => controller.decryptInboxItem(id, "pw", { vaultSession: session() });
    await expect(open()).rejects.toThrow("The password may be wrong");
    await damage("inbox", id);
    await expect(open()).rejects.toThrow("stored audio has been damaged");
    expect(await listMessengerBlobIds("inbox")).toEqual([id]);
    expect(controller.state.inbox).toHaveLength(1);
  });

  it("says nothing more once the vault has locked", async () => {
    const controller = new MessengerController(defaultMessengerState(), async () => {
      bumpVaultLockGeneration();
      return wrongPassword();
    });
    const { id } = await controller.importInboxFile(song(1, 2, 3), null, session());
    await damage("inbox", id);
    await expect(controller.decryptInboxItem(id, "pw", { vaultSession: session() })).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});

it("a damaged song does not stop the vault from opening, and is not removed", async () => {
  const controller = new MessengerController();
  const { id } = await controller.importInboxFile(song(1, 2, 3), null, session());
  await damage("inbox", id);
  expect(await reconcileMessengerAttachments(controller.state)).toEqual({ checked: true, missingAudio: 0, newlySetAside: 0 });
  expect(await listMessengerBlobIds("inbox")).toEqual([id]);
});
