import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listMessengerBlobIds, putMessengerBlob } from "../src/lib/messenger/blob-store";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import * as vaultModule from "../src/lib/vault";
import { __test_setOnVaultBlobPut, loadVaultBlob, openVault, saveVaultBlob, sealVault } from "../src/lib/vault";
import { assertVaultLifecycleMayApplyMemory, assertVaultLifecycleUiTransition, beginVaultLifecycle } from "../src/lib/vault-lifecycle";
import { executeVaultSealAndCommit, VaultPersistNotCommittedError } from "../src/lib/vault-persist";
import { parseVaultPayload, sealVaultPayloadShape, VAULT_INNER_SCHEMA_VERSION } from "../src/lib/vault-payload";
import { assertVaultGenerationUnchanged, assertVaultSessionActive, bumpVaultLockGeneration, currentVaultLockGeneration } from "../src/lib/vault-session";
import { createNewVaultOnDevice, persistInitialVaultBlob, restoreVaultBackupFromFile, unlockExistingVaultFromDisk } from "../src/lib/vault-unlock-flow";

vi.mock("../src/lib/crypto", async (original) => ({
  ...(await original<object>()),
  deriveBitsFromPassword: (await import("./fuzz/fast-kdf")).deriveBitsFromPassword,
}));

const empty = () => sealVaultPayloadShape([], defaultMessengerState());

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe("vault contents", () => {
  it("must be a list of passwords or a vault that has one", () => {
    for (const contents of [null, 1, "text", true, {}, { entries: "none" }, { messenger: {} }]) {
      expect(() => parseVaultPayload(contents), JSON.stringify(contents)).toThrow("Vault contents are invalid.");
    }
    expect(parseVaultPayload([]).entries).toEqual([]);
    expect(parseVaultPayload([{ label: "Old", password: "pw" }]).entries).toMatchObject([{ label: "Old", password: "pw" }]);
    expect(parseVaultPayload([null, "x"]).entries).toMatchObject([{ label: "" }, { label: "" }]);
  });

  it("still opens with a damaged record or Messenger part, which becomes an empty one", () => {
    const read = (messenger: unknown) => parseVaultPayload({ entries: [], messenger }).messenger;
    for (const bad of [null, undefined, 1, "x"]) {
      expect(read(bad), `${bad}`).toEqual(defaultMessengerState());
      expect(read({ settings: bad }).settings, `${bad}`).toEqual({ saveMessageHistory: false });
      const messenger = read({ settings: { saveMessageHistory: true }, contacts: [bad], inbox: [bad], outbox: [bad], history: [bad] });
      expect(messenger, `${bad}`).toMatchObject({
        contacts: [{ displayName: "", password: "" }],
        inbox: [{ filename: "received.wav", sizeBytes: 0, status: "sealed" }],
        outbox: [{ filename: "songseal-encoded.wav", sizeBytes: 0, markedSent: false }],
        history: [{ body: "" }],
      });
    }
  });

  it("must not come from a newer version", () => {
    expect(VAULT_INNER_SCHEMA_VERSION).toBe(3);
    expect(() => parseVaultPayload({ schemaVersion: 3, entries: [] })).not.toThrow();
    expect(() => parseVaultPayload({ schemaVersion: 4, entries: [] })).toThrow("newer Songseal version");
  });
});

describe("songs set aside", () => {
  const song = { id: "a", filename: "a.wav", sizeBytes: 5, contactId: null };
  const inbox = { ...song, importedAt: 1, status: "sealed" };
  const outbox = { ...song, createdAt: 1, markedSent: true };
  const read = (setAside: unknown) => parseVaultPayload({ schemaVersion: 3, entries: [], messenger: { setAside } }).messenger.setAside;

  it("come back as they were", () => {
    const songs = [
      { kind: "inbox", reason: "deleted", at: 1, item: inbox },
      { kind: "outbox", reason: "replaced", at: 1, item: outbox },
      { kind: "inbox", reason: "unlisted", at: 1, item: { ...inbox, id: "b", sha256: "0f".repeat(32) } },
    ];
    expect(read(songs)).toEqual(songs);
  });

  it("keep older versions, which would delete them, from opening the vault", () => {
    const version = (setAside: unknown) => sealVaultPayloadShape([], parseVaultPayload({ entries: [], messenger: { setAside } }).messenger).schemaVersion;
    expect(version([])).toBe(2);
    expect(version([{ kind: "inbox", reason: "deleted", at: 1, item: inbox }])).toBe(2);
    expect(version([{ kind: "inbox", reason: "replaced", at: 1, item: inbox }])).toBe(3);
  });

  it("are dropped unless they point at audio, and lose any reason or hash that makes no sense", () => {
    const good = { kind: "inbox", reason: "deleted", at: 1, item: inbox };
    for (const bad of [null, 1, "x", {}, { ...good, kind: "other" }, { ...good, item: null }, { ...good, item: { ...inbox, id: "" } }, { ...good, item: { ...inbox, id: 7 } }]) {
      expect(read([bad]), JSON.stringify(bad)).toBeUndefined();
    }
    expect(read([{ ...good, reason: "other" }])).toMatchObject([{ reason: "unlisted" }]);
    for (const sha256 of ["0f", "0F".repeat(32), ["0f".repeat(32)], 5]) {
      expect(read([{ ...good, item: { ...inbox, sha256 } }])![0]!.item).not.toHaveProperty("sha256");
    }
  });
});

describe("sealing a vault", () => {
  it("needs a passphrase and a password step that is neither quick nor endless", async () => {
    await expect(sealVault("", empty())).rejects.toThrow("master passphrase is required");
    await expect(sealVault("master", empty(), 99_999)).rejects.toThrow("unsupported KDF");
    await expect(sealVault("master", empty(), 2_000_001)).rejects.toThrow("unsupported KDF");
    for (const iterations of [600_000.5, NaN, Infinity, "600000"]) {
      await expect(sealVault("master", empty(), iterations as number), `${iterations}`).rejects.toThrow("unsupported KDF");
    }
    const blob = await sealVault("master", empty());
    expect(blob.iterations).toBe(600_000);
    await expect(openVault("", blob)).rejects.toThrow("master passphrase is required");
  });
});

describe("a vault that is locked while it is being saved", () => {
  it("is not written, whenever the lock comes before the write", async () => {
    const blob = await sealVault("master", empty());
    const before = currentVaultLockGeneration();
    bumpVaultLockGeneration();
    await expect(saveVaultBlob(blob, { expectedGeneration: before })).rejects.toBeInstanceOf(VaultPersistNotCommittedError);

    const whileOpening = saveVaultBlob(blob, { expectedGeneration: currentVaultLockGeneration() });
    bumpVaultLockGeneration();
    await expect(whileOpening).rejects.toBeInstanceOf(VaultPersistNotCommittedError);

    const seal = vi.fn(async () => blob);
    await expect(executeVaultSealAndCommit(before, seal)).rejects.toBeInstanceOf(VaultPersistNotCommittedError);
    expect(seal).not.toHaveBeenCalled();
    expect(await loadVaultBlob()).toBeNull();
  });

  it("ends the session and any work that began before", () => {
    const generation = currentVaultLockGeneration();
    const ticket = beginVaultLifecycle();
    expect(() => assertVaultLifecycleMayApplyMemory(ticket)).not.toThrow();
    const newer = beginVaultLifecycle();
    expect(() => assertVaultLifecycleMayApplyMemory(ticket)).toThrow("superseded");
    expect(() => assertVaultLifecycleUiTransition(ticket)).toThrow("superseded");
    bumpVaultLockGeneration();
    expect(() => assertVaultLifecycleMayApplyMemory(newer)).toThrow("session ended");
    expect(() => assertVaultSessionActive(generation)).toThrow("session ended");
    expect(() => assertVaultGenerationUnchanged(generation)).toThrow("session ended");
    expect(() => assertVaultGenerationUnchanged(currentVaultLockGeneration())).not.toThrow();
  });
});

describe("a master passphrase with accents", () => {
  const composed = "caf\u00e9";
  const decomposed = "cafe\u0301";
  const unlock = (typed: string) => unlockExistingVaultFromDisk(typed, beginVaultLifecycle(), () => {});

  it("opens the vault however it was typed, and says which form to save under", async () => {
    for (const saved of [composed, decomposed]) {
      await saveVaultBlob(await sealVault(saved, empty()));
      for (const typed of [composed, decomposed]) {
        expect((await unlock(typed)).masterPassphrase).toBe(saved);
      }
      await expect(unlock("cafe")).rejects.toThrow("Check the master passphrase");
    }
  });

  it("opens a backup from another device, and keeps this vault's own form", async () => {
    const backupJson = await sealVault(decomposed, empty());
    await saveVaultBlob(await sealVault(composed, empty()));
    const result = await restoreVaultBackupFromFile({
      masterPassphrase: composed,
      backupJson,
      fileSizeBytes: 1,
      lifecycle: beginVaultLifecycle(),
      readMemory: () => ({ entries: [], messenger: defaultMessengerState() }),
      applyMemory: () => {},
      confirmReplace: () => true,
    });
    expect(result).toEqual({ restored: true, songsWithoutAudio: 0 });
    await expect(openVault(composed, (await loadVaultBlob())!)).resolves.toBeDefined();
  });

  it("tries no other form when the passphrase was right or has no accents", async () => {
    const decrypt = vi.spyOn(crypto.subtle, "decrypt");
    await saveVaultBlob(await sealVault("plain", empty()));
    await expect(unlock("other")).rejects.toThrow("Check the master passphrase");
    expect(decrypt).toHaveBeenCalledTimes(1);
    await saveVaultBlob(await sealVault(composed, { schemaVersion: 4, entries: [] } as never));
    await expect(unlock(composed)).rejects.toThrow("newer Songseal version");
    expect(decrypt).toHaveBeenCalledTimes(2);
    decrypt.mockRestore();
  });
});

describe("creating and restoring", () => {
  it("never replaces an existing vault with a new one", async () => {
    await createNewVaultOnDevice("master", defaultMessengerState());
    const first = await loadVaultBlob();
    await expect(createNewVaultOnDevice("other", defaultMessengerState())).rejects.toThrow("already exists");
    expect(await loadVaultBlob()).toEqual(first);
  });

  it("does not report a new vault as open if something newer began", async () => {
    const ticket = beginVaultLifecycle();
    beginVaultLifecycle();
    await expect(persistInitialVaultBlob("master", [], defaultMessengerState(), ticket)).rejects.toThrow("superseded");
  });

  it("leaves the vault alone if it was locked, or something newer began, before the backup was agreed to", async () => {
    const existing = await sealVault("master", empty());
    const backupJson = await sealVault("master", empty());
    for (const interrupt of [bumpVaultLockGeneration, beginVaultLifecycle]) {
      for (const when of ["opening", "asking"]) {
        await saveVaultBlob(existing);
        const applyMemory = vi.fn();
        const confirmReplace = vi.fn(() => {
          if (when === "asking") interrupt();
          return true;
        });
        const work = restoreVaultBackupFromFile({
          masterPassphrase: "master",
          backupJson,
          fileSizeBytes: 1,
          lifecycle: beginVaultLifecycle(),
          readMemory: () => ({ entries: [], messenger: defaultMessengerState() }),
          applyMemory,
          confirmReplace,
        });
        if (when === "opening") interrupt();
        await expect(work).rejects.toThrow(/superseded|session ended/);
        expect(confirmReplace).toHaveBeenCalledTimes(when === "asking" ? 1 : 0);
        expect(applyMemory).not.toHaveBeenCalled();
        expect(await loadVaultBlob()).toEqual(existing);
      }
    }
  });

  it("drops a restored or unlocked vault that something newer has overtaken, and leaves the songs alone", async () => {
    // Checking the songs deletes this one, so it is still there only if the check stopped in time.
    const item = { id: "a", filename: "a.wav", sizeBytes: 1, contactId: null, createdAt: 1, markedSent: false };
    const messenger = { ...defaultMessengerState(), setAside: [{ kind: "outbox" as const, reason: "deleted" as const, at: 1, item }] };
    const blob = await sealVault("master", sealVaultPayloadShape([], messenger));
    const memory = { entries: [], messenger };
    const song = new Blob([Uint8Array.of(1)]);
    const soon = () => queueMicrotask(beginVaultLifecycle);
    for (const action of ["restore", "unlock"]) {
      for (const moment of ["before applying", "while applying", "after applying"]) {
        // Unlocking checks the songs first, so applying is the last thing it does.
        if (action === "unlock" && moment === "after applying") continue;
        globalThis.indexedDB = new IDBFactory();
        await saveVaultBlob(blob);
        await putMessengerBlob("outbox", "a", song);
        const applyMemory = vi.fn(() => {
          if (moment === "while applying") beginVaultLifecycle();
          if (moment === "after applying") soon();
        });
        const lifecycle = beginVaultLifecycle();
        if (moment === "before applying" && action === "restore") __test_setOnVaultBlobPut(beginVaultLifecycle);
        const work =
          action === "unlock"
            ? unlockExistingVaultFromDisk("master", lifecycle, applyMemory)
            : restoreVaultBackupFromFile({ masterPassphrase: "master", backupJson: blob, fileSizeBytes: 1, lifecycle, readMemory: () => memory, applyMemory, confirmReplace: () => true });
        if (moment === "before applying" && action === "unlock") beginVaultLifecycle();
        await expect(work, `${action}, ${moment}`).rejects.toThrow("superseded");
        __test_setOnVaultBlobPut(null);
        expect(applyMemory).toHaveBeenCalledTimes(moment === "before applying" ? 0 : 1);
        // An unlock has already checked the songs by the time it applies the vault.
        const checked = action === "unlock" && moment === "while applying";
        expect(await listMessengerBlobIds("outbox"), `${action}, ${moment}`).toEqual(checked ? [] : ["a"]);
      }
    }
  });

  it("drops an overtaken restore or unlock even when the songs cannot be listed", async () => {
    const blob = await sealVault("master", empty());
    await saveVaultBlob(blob);
    const open = indexedDB.open.bind(indexedDB);
    vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
      if (name === "songseal-messenger-blobs") throw new Error("unreadable");
      return open(name, version);
    });
    const applyMemory = vi.fn();
    const unlocking = unlockExistingVaultFromDisk("master", beginVaultLifecycle(), applyMemory);
    beginVaultLifecycle();
    await expect(unlocking).rejects.toThrow("superseded");
    expect(applyMemory).not.toHaveBeenCalled();

    const restoring = restoreVaultBackupFromFile({
      masterPassphrase: "master",
      backupJson: blob,
      fileSizeBytes: 1,
      lifecycle: beginVaultLifecycle(),
      readMemory: () => ({ entries: [], messenger: defaultMessengerState() }),
      applyMemory: () => void beginVaultLifecycle(),
      confirmReplace: () => true,
    });
    await expect(restoring).rejects.toThrow("superseded");
  });

  it("says when there is no vault to unlock", async () => {
    await expect(unlockExistingVaultFromDisk("master", beginVaultLifecycle(), () => {})).rejects.toThrow("No vault found");
  });

  it("changes nothing if the songs it sets aside would make the vault too large to restore again", async () => {
    const existing = await sealVault("master", empty());
    await saveVaultBlob(existing);
    const size = vi.spyOn(vaultModule, "serializeVaultBackup").mockReturnValue("x".repeat(64 * 1024 * 1024 + 1));
    const applyMemory = vi.fn();
    await expect(
      restoreVaultBackupFromFile({
        masterPassphrase: "master",
        backupJson: await sealVault("master", empty()),
        fileSizeBytes: 1,
        lifecycle: beginVaultLifecycle(),
        readMemory: () => ({ entries: [], messenger: defaultMessengerState() }),
        applyMemory,
        confirmReplace: () => true,
      }),
    ).rejects.toThrow("Not imported");
    size.mockRestore();
    expect(applyMemory).not.toHaveBeenCalled();
    expect(await loadVaultBlob()).toEqual(existing);
  });

  it("refuses an oversized backup before the password step", async () => {
    const backupJson = await sealVault("master", empty());
    const { deriveBitsFromPassword } = await import("./fuzz/fast-kdf");
    deriveBitsFromPassword.mockClear();
    await expect(
      restoreVaultBackupFromFile({
        masterPassphrase: "master",
        backupJson,
        fileSizeBytes: 64 * 1024 * 1024 + 1,
        lifecycle: beginVaultLifecycle(),
        readMemory: () => ({ entries: [], messenger: defaultMessengerState() }),
        applyMemory: () => {},
        confirmReplace: () => true,
      }),
    ).rejects.toThrow("too large");
    expect(deriveBitsFromPassword).not.toHaveBeenCalled();
  });
});
