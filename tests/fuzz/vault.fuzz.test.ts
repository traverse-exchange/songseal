import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import * as fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64, toArrayBuffer, utf8Bytes } from "../../src/lib/bytes";
import { importAesKey } from "../../src/lib/crypto";
import { getMessengerBlob, listMessengerBlobIds, putMessengerBlob } from "../../src/lib/messenger/blob-store";
import { defaultMessengerState } from "../../src/lib/messenger/defaults";
import {
  MAX_MESSENGER_ATTACHMENT_BYTES,
  MAX_MESSENGER_CONTACTS,
  MAX_MESSENGER_HISTORY_ITEMS,
  MAX_MESSENGER_ITEMS_PER_MAILBOX,
} from "../../src/lib/messenger/limits";
import { clearMessengerMemory, cloneMessengerState } from "../../src/lib/messenger/memory";
import { clearVaultEntries, loadVaultBlob, openVault, saveVaultBlob, sealVault, type VaultBlob } from "../../src/lib/vault";
import { validateVaultBlobEnvelope } from "../../src/lib/vault-kdf";
import { beginVaultLifecycle } from "../../src/lib/vault-lifecycle";
import { drainVaultWriteQueue, runSerializedVaultPersist } from "../../src/lib/vault-persist";
import { parseVaultPayload, sealVaultPayloadShape, type VaultPayload } from "../../src/lib/vault-payload";
import { bumpVaultLockGeneration, currentVaultLockGeneration } from "../../src/lib/vault-session";
import { restoreVaultBackupFromFile, unlockExistingVaultFromDisk, type VaultMemorySnapshot } from "../../src/lib/vault-unlock-flow";
import { FUZZ_TIMEOUT, runs } from "./config";
import { deriveBitsFromPassword } from "./fast-kdf";

vi.mock("../../src/lib/crypto", async (original) => ({
  ...(await original<object>()),
  deriveBitsFromPassword: (await import("./fast-kdf")).deriveBitsFromPassword,
}));

const MASTER = "the master passphrase";

/** Anything JSON can hold, including numbers too large to represent and objects that cannot become text. */
const junk = fc.oneof(
  { weight: 4, arbitrary: fc.jsonValue({ maxDepth: 2 }) },
  fc.constantFrom<unknown>(null, "", "1e999", "constructor", -1, 0.5, 1e308, Number.MAX_SAFE_INTEGER + 1, JSON.parse("1e999"), { toString: 1 }, [[]]),
);
const id = fc.oneof({ weight: 5, arbitrary: fc.constantFrom("a", "b", "c", "d") }, fc.string({ minLength: 1, maxLength: 8 }));
const time = fc.nat(2_000_000_000);
const contact = { id, displayName: fc.string(), notes: fc.string(), password: fc.string(), createdAt: time, updatedAt: time };
const inbox = {
  id,
  filename: fc.string(),
  sizeBytes: fc.integer({ min: 1, max: MAX_MESSENGER_ATTACHMENT_BYTES }),
  importedAt: time,
  contactId: fc.option(id),
  status: fc.constantFrom("sealed", "opened"),
};
const outbox = { id, filename: fc.string(), sizeBytes: inbox.sizeBytes, createdAt: time, contactId: fc.option(id), markedSent: fc.boolean() };
const setAsideSong = fc.oneof(
  fc.record({ kind: fc.constant("inbox"), reason: fc.constantFrom("replaced", "deleted"), at: time, item: fc.record(inbox) }),
  fc.record({ kind: fc.constant("outbox"), reason: fc.constantFrom("replaced", "deleted"), at: time, item: fc.record(outbox) }),
);
const history = { id, body: fc.string(), contactId: fc.option(id), sourceFilename: fc.string(), recoveredAt: time, inboxItemId: fc.option(id) };
const entry = { id, label: fc.string(), password: fc.string(), note: fc.string(), createdAt: time };

type Fields = Record<string, fc.Arbitrary<unknown>>;
const list = (fields: Fields, wrong: boolean) => {
  const bad = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, fc.oneof({ weight: 6, arbitrary: value }, junk)]));
  const item = wrong ? fc.oneof({ weight: 6, arbitrary: fc.record(bad, { requiredKeys: [] }) }, junk) : fc.record(fields);
  const items = wrong ? fc.array(item, { maxLength: 5 }) : fc.uniqueArray(item, { maxLength: 5, selector: (each) => (each as { id: string }).id });
  return wrong ? fc.oneof({ weight: 8, arbitrary: items }, junk) : items;
};
const contents = (wrong: boolean): fc.Arbitrary<unknown> => {
  const maybe = (value: fc.Arbitrary<unknown>) => (wrong ? fc.oneof({ weight: 8, arbitrary: value }, junk) : value);
  const shape = {
    schemaVersion: maybe(fc.constant(2)),
    entries: list(entry, wrong),
    messenger: maybe(
      fc.record({
        contacts: list(contact, wrong),
        inbox: list(inbox, wrong),
        outbox: list(outbox, wrong),
        history: list(history, wrong),
        ...(wrong ? { setAside: fc.oneof({ weight: 3, arbitrary: fc.array(fc.oneof({ weight: 6, arbitrary: setAsideSong }, junk), { maxLength: 5 }) }, junk) } : {}),
        settings: maybe(fc.record({ saveMessageHistory: wrong ? fc.oneof(fc.boolean(), junk) : fc.constant(true) })),
      }),
    ),
  };
  return wrong ? fc.oneof({ weight: 8, arbitrary: fc.record(shape, { requiredKeys: [] }) }, list(entry, true), junk) : fc.record(shape);
};
const goodContents = contents(false) as fc.Arbitrary<VaultPayload>;
const anyContents = fc.oneof(goodContents, contents(true));

/** Parses the way the app does: what was sealed is text, so only what JSON can carry arrives. */
const parse = (value: unknown) => parseVaultPayload(JSON.parse(JSON.stringify(value)));

/** Seals contents that the app itself would never write. */
async function sealAnything(value: unknown, password = MASTER): Promise<VaultBlob> {
  const [salt, iv, iterations] = [new Uint8Array(16).fill(1), new Uint8Array(12).fill(2), 100_000];
  const key = await importAesKey(await deriveBitsFromPassword(password, salt, 256, iterations));
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, toArrayBuffer(utf8Bytes(text)));
  return { v: 1, kdf: "PBKDF2-SHA256", iterations, salt: bytesToBase64(salt), iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(sealed)) };
}

describe("fuzzing vault contents", () => {
  it("keeps everything in contents the app wrote itself", async () => {
    await fc.assert(
      fc.property(goodContents, (payload) => {
        expect(parse(payload)).toEqual(payload);
      }),
      runs(1_000),
    );
  }, FUZZ_TIMEOUT);

  it("keeps every password and song in backups from older versions", async () => {
    const old = goodContents.chain(({ entries, messenger }) => {
      const { setAside: _, ...known } = messenger;
      return fc.constantFrom<[unknown, object]>(
        [entries, { entries }],
        [{ entries }, { entries }],
        [{ entries, messenger: { ...known } }, { entries, messenger: known }],
        [{ schemaVersion: 1, entries, messenger: { contacts: known.contacts } }, { entries, messenger: { contacts: known.contacts } }],
        [{ schemaVersion: 2, entries, messenger: known }, { entries, messenger: known }],
      );
    });
    await fc.assert(
      fc.property(old, async ([saved, expected]) => {
        const opened = await openVault(MASTER, await sealAnything(saved));
        expect(opened).toMatchObject(JSON.parse(JSON.stringify(expected)));
      }),
      runs(300),
    );
  }, FUZZ_TIMEOUT);

  /** The records the app would use, or null if it refuses the contents. */
  function read(value: unknown): VaultPayload | null {
    try {
      return parse(value);
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      return null;
    }
  }
  const lists = ({ entries, messenger }: VaultPayload) => [entries, messenger.contacts, messenger.inbox, messenger.outbox, messenger.history];

  it("turns any contents into complete records within the count limits, or refuses them", async () => {
    await fc.assert(
      fc.property(anyContents, (value) => {
        const payload = read(value);
        if (!payload) return;
        const { contacts, inbox, outbox, history, settings } = payload.messenger;
        const text = (...values: unknown[]) => values.forEach((each) => expect(each).toBeTypeOf("string"));
        for (const each of payload.entries) text(each.id, each.label, each.password, each.note);
        for (const each of contacts) text(each.id, each.displayName, each.notes, each.password);
        for (const each of [...inbox, ...outbox]) text(each.id, each.filename);
        for (const each of history) text(each.id, each.body, each.sourceFilename);
        for (const each of inbox) expect(["sealed", "opened"]).toContain(each.status);
        for (const each of outbox) expect(each.markedSent).toBeTypeOf("boolean");
        for (const each of [...inbox, ...outbox, ...history]) if (each.contactId !== null) text(each.contactId);
        expect(settings.saveMessageHistory).toBeTypeOf("boolean");
        if (!settings.saveMessageHistory) expect(history).toEqual([]);
      }),
      runs(5_000),
    );
  }, FUZZ_TIMEOUT);

  it.each([
    ["contacts", MAX_MESSENGER_CONTACTS],
    ["inbox", MAX_MESSENGER_ITEMS_PER_MAILBOX],
    ["outbox", MAX_MESSENGER_ITEMS_PER_MAILBOX],
    ["history", MAX_MESSENGER_HISTORY_ITEMS],
  ])("refuses more %s than the limit", async (name, limit) => {
    const holding = (count: number) => ({
      entries: [],
      messenger: { settings: { saveMessageHistory: true }, [name]: Array.from({ length: count }, (_, i) => ({ id: `${i}` })) },
    });
    expect(read(holding(limit))).not.toBeNull();
    expect(read(holding(limit + 1))).toBeNull();
  });

  it("gives every record a usable size, date and id of its own", async () => {
    await fc.assert(
      fc.property(anyContents, (value) => {
        const payload = read(value);
        if (!payload) return;
        for (const items of lists(payload)) {
          expect(items.every((item) => item.id !== "")).toBe(true);
          expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
          for (const [key, date] of items.flatMap((item) => Object.entries(item))) {
            if (/At$/.test(key)) expect(date).toSatisfy((n) => Number.isFinite(n) && n >= 0);
          }
        }
        const aside = payload.messenger.setAside ?? [];
        expect(new Set(aside.map(({ kind, item }) => `${kind}/${item.id}`)).size).toBe(aside.length);
        for (const { kind, at, item } of aside) {
          expect(["inbox", "outbox"]).toContain(kind);
          expect(at).toSatisfy((n) => Number.isFinite(n) && n >= 0);
          expect(item.id).not.toBe("");
        }
        for (const { sizeBytes } of [...payload.messenger.inbox, ...payload.messenger.outbox, ...aside.map(({ item }) => item)]) {
          expect(sizeBytes).toSatisfy(Number.isSafeInteger);
          expect(sizeBytes).toBeGreaterThanOrEqual(0);
          expect(sizeBytes).toBeLessThanOrEqual(MAX_MESSENGER_ATTACHMENT_BYTES);
        }
        // Saving and opening again must not change anything further.
        expect(parse(payload)).toEqual(payload);
      }),
      runs(5_000),
    );
  }, FUZZ_TIMEOUT);
});

describe("fuzzing the vault envelope", () => {
  const good: VaultBlob = {
    v: 1,
    kdf: "PBKDF2-SHA256",
    iterations: 600_000,
    salt: bytesToBase64(new Uint8Array(16)),
    iv: bytesToBase64(new Uint8Array(12)),
    ciphertext: bytesToBase64(new Uint8Array(40)),
  };
  const base64 = fc.uint8Array({ maxLength: 40 }).map(bytesToBase64);
  const cost = fc.oneof(fc.integer(), fc.double(), fc.constantFrom(99_999, 100_000, 2_000_000, 2_000_001, "600000", [600_000], null));
  const change = fc.oneof(
    fc.record({ iterations: cost }),
    fc.record({ v: junk, kdf: junk, iterations: junk, salt: junk, iv: junk, ciphertext: junk }, { requiredKeys: [] }),
    fc.record({ salt: base64, iv: base64, ciphertext: base64 }, { requiredKeys: [] }),
    // An array of one text turns into that text when it is decoded.
    fc.constantFrom({ salt: [good.salt] }, { iv: [good.iv] }, { ciphertext: [good.ciphertext] }, { ciphertext: bytesToBase64(new Uint8Array(16)) }),
  );
  const bytesIn = (value: unknown) => {
    try {
      return typeof value === "string" ? atob(value).length : -1;
    } catch {
      return -1;
    }
  };
  const isValid = (blob: VaultBlob | null) =>
    blob?.v === 1 &&
    blob.kdf === "PBKDF2-SHA256" &&
    Number.isInteger(blob.iterations) &&
    blob.iterations >= 100_000 &&
    blob.iterations <= 2_000_000 &&
    bytesIn(blob.salt) === 16 &&
    bytesIn(blob.iv) === 12 &&
    bytesIn(blob.ciphertext) >= 16;

  it("does the slow password step only for an envelope that is right in every field", async () => {
    await fc.assert(
      fc.property(fc.oneof({ weight: 9, arbitrary: change.map((each) => ({ ...good, ...each })) }, junk), async (value) => {
        const blob = value as VaultBlob;
        const valid = isValid(blob);
        if (valid) expect(() => validateVaultBlobEnvelope(blob)).not.toThrow();
        else expect(() => validateVaultBlobEnvelope(blob)).toThrow(/^This vault backup /);
        deriveBitsFromPassword.mockClear();
        await expect(openVault(MASTER, blob)).rejects.toThrow(valid ? /Check the master passphrase/ : /^This vault backup /);
        expect(deriveBitsFromPassword).toHaveBeenCalledTimes(valid ? 1 : 0);
      }),
      runs(3_000),
    );
  }, FUZZ_TIMEOUT);

  it("opens only with the right password and undamaged contents", async () => {
    const blob = await sealVault(MASTER, sealVaultPayloadShape([], defaultMessengerState()));
    await fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.constantFrom("salt", "iv", "ciphertext"), fc.nat(), fc.integer({ min: 1, max: 255 }), async (password, field, place, flip) => {
        fc.pre(password !== MASTER);
        await expect(openVault(password, blob)).rejects.toThrow(/Check the master passphrase/);
        const bytes = Uint8Array.from(atob(blob[field]), (char) => char.charCodeAt(0));
        bytes[place % bytes.length]! ^= flip;
        await expect(openVault(MASTER, { ...blob, [field]: bytesToBase64(bytes) })).rejects.toThrow(/Check the master passphrase/);
      }),
      runs(300),
    );
  }, FUZZ_TIMEOUT);
});

describe("fuzzing vault storage", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  /** Everything the device holds. */
  async function stored() {
    const songs = [];
    for (const kind of ["inbox", "outbox"] as const) {
      for (const key of await listMessengerBlobIds(kind)) {
        songs.push([kind, key, [...new Uint8Array(await (await getMessengerBlob(kind, key))!.arrayBuffer())]]);
      }
    }
    return { vault: await loadVaultBlob(), songs };
  }

  it("changes nothing when a backup is refused, however it is broken", async () => {
    const memoryNow = sealVaultPayloadShape([{ id: "a", label: "Mine", password: "pw", note: "", createdAt: 1 }], {
      ...defaultMessengerState(),
      inbox: [{ id: "a", filename: "a.wav", sizeBytes: 1, importedAt: 1, contactId: null, status: "sealed" }],
      outbox: [{ id: "b", filename: "b.wav", sizeBytes: 1, createdAt: 1, contactId: null, markedSent: false }],
    });
    const envelope = fc.option(fc.record({ v: junk, kdf: junk, iterations: junk, salt: junk, iv: junk, ciphertext: junk }, { requiredKeys: [] }));
    await fc.assert(
      fc.property(fc.oneof(anyContents, fc.string()), envelope, fc.boolean(), fc.boolean(), async (value, damage, agree, rightPassword) => {
        globalThis.indexedDB = new IDBFactory();
        await saveVaultBlob(await sealVault(MASTER, memoryNow));
        await putMessengerBlob("inbox", "a", new Blob([Uint8Array.of(1)]));
        await putMessengerBlob("outbox", "b", new Blob([Uint8Array.of(2)]));
        let memory: VaultMemorySnapshot = memoryNow;
        const before = await stored();
        const backup = { ...(await sealAnything(value, rightPassword ? MASTER : "another")), ...damage } as VaultBlob;
        let restored = false;
        try {
          const result = await restoreVaultBackupFromFile({
            masterPassphrase: MASTER,
            backupJson: backup,
            fileSizeBytes: JSON.stringify(backup).length,
            lifecycle: beginVaultLifecycle(),
            readMemory: () => memory,
            applyMemory: (next) => (memory = next),
            confirmReplace: () => agree,
          });
          restored = result.restored;
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
        }
        if (restored) {
          expect(agree && rightPassword).toBe(true);
          const opened = await openVault(MASTER, (await loadVaultBlob())!);
          const secrets = (from: VaultMemorySnapshot) => from.entries.map(({ label, password, note }) => [label, password, note]);
          expect(secrets(opened)).toEqual(secrets(memory));
        } else {
          expect(memory).toBe(memoryNow);
          expect(await stored()).toEqual(before);
        }
      }),
      runs(400),
    );
  }, FUZZ_TIMEOUT);

  it("holds a whole vault and leaves nothing in memory, whatever order work, locking and unlocking happen in", async () => {
    const step = fc.record({ action: fc.constantFrom("add", "unlock", "restore", "lock"), wait: fc.nat(12) });
    await fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 14 }), async (steps) => {
        globalThis.indexedDB = new IDBFactory();
        const named = (label: string) => ({ id: label, label, password: `pw-${label}`, note: "", createdAt: 1 });
        const backup = await sealVault(MASTER, sealVaultPayloadShape([named("backup")], defaultMessengerState()));
        await saveVaultBlob(await sealVault(MASTER, sealVaultPayloadShape([named("first")], defaultMessengerState())));
        const empty = (): VaultMemorySnapshot => ({ entries: [], messenger: defaultMessengerState() });
        let memory = empty();
        let unlocked = false;
        const lock = () => {
          bumpVaultLockGeneration();
          beginVaultLifecycle();
          clearVaultEntries(memory.entries);
          clearMessengerMemory(memory.messenger);
          unlocked = false;
        };
        const apply = (next: VaultMemorySnapshot) => {
          memory = { entries: next.entries, messenger: cloneMessengerState(next.messenger) };
          unlocked = true;
        };
        lock();
        const saved = new Set(["first"]);
        const work: Promise<unknown>[] = [];
        const start = (job: Promise<unknown>) => work.push(job.catch((error: unknown) => expect(error).toBeInstanceOf(Error)));

        for (const [index, { action, wait }] of steps.entries()) {
          if (action === "lock") lock();
          if (action === "unlock") start(unlockExistingVaultFromDisk(MASTER, beginVaultLifecycle(), apply));
          if (action === "restore") {
            start(
              restoreVaultBackupFromFile({
                masterPassphrase: MASTER,
                backupJson: backup,
                fileSizeBytes: 1,
                lifecycle: beginVaultLifecycle(),
                readMemory: () => memory,
                applyMemory: apply,
                confirmReplace: () => true,
              }),
            );
          }
          if (action === "add" && unlocked) {
            const label = `added-${index}`;
            saved.add(label);
            memory.entries.push(named(label));
            start(runSerializedVaultPersist(currentVaultLockGeneration(), () => sealVault(MASTER, sealVaultPayloadShape(memory.entries, memory.messenger))));
          }
          for (let i = 0; i < wait; i++) await new Promise((resolve) => setImmediate(resolve));
          if (!unlocked) expect(memory).toEqual(empty());
        }
        lock();
        await Promise.all(work);
        await drainVaultWriteQueue();
        expect(unlocked).toBe(false);
        expect(memory).toEqual(empty());
        const onDisk = await openVault(MASTER, (await loadVaultBlob())!);
        expect(onDisk.entries.length).toBeGreaterThan(0);
        for (const item of onDisk.entries) {
          expect(item.password).toBe(`pw-${item.label}`);
          expect(item.label === "backup" || saved.has(item.label)).toBe(true);
        }
      }),
      runs(300),
    );
  }, FUZZ_TIMEOUT);
});
