import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMessengerBlob, listMessengerBlobIds, putMessengerBlob } from "../../src/lib/messenger/blob-store";
import { defaultMessengerState } from "../../src/lib/messenger/defaults";
import { clearMessengerMemory } from "../../src/lib/messenger/memory";
import { reconcileMessengerAttachments } from "../../src/lib/messenger/reconcile";
import { isListed } from "../../src/lib/messenger/set-aside";
import type { InboxItemMeta, MessengerState, OutboxItemMeta, SetAsideSong } from "../../src/lib/messenger/types";
import { FUZZ_TIMEOUT, runs } from "./config";

const KINDS = ["inbox", "outbox"] as const;
/** Few enough that the same id is often in both mailboxes, set aside, stored, or several of these. */
const IDS = ["a", "b", "c", "d"];
const kind = fc.constantFrom(...KINDS);
const id = fc.constantFrom(...IDS);

function item(where: "inbox" | "outbox", name: string, sizeBytes: number): InboxItemMeta | OutboxItemMeta {
  const song = { id: name, filename: `${where}-${name}.wav`, sizeBytes, contactId: null };
  return where === "inbox" ? { ...song, importedAt: 1, status: "sealed" } : { ...song, createdAt: 1, markedSent: true };
}

const key = (where: string, name: string) => `${where}/${name}`;
const place = fc.tuple(kind, id);
const rows = fc.uniqueArray(fc.tuple(place, fc.constantFrom(0, 0, 77)), { selector: ([[where, name]]) => key(where, name), maxLength: 8 });
const aside = fc.uniqueArray(fc.tuple(place, fc.constantFrom("deleted", "deleted", "replaced", "unlisted")), { selector: ([[where, name]]) => key(where, name), maxLength: 5 });
const audio = fc.uniqueArray(fc.tuple(place, fc.integer({ min: 1, max: 9 })), { selector: ([[where, name]]) => key(where, name), maxLength: 8 });

const input = fc.record({ rows, aside, audio });
type Input = typeof input extends fc.Arbitrary<infer T> ? T : never;

async function setUp({ rows, aside, audio }: Input): Promise<MessengerState> {
  globalThis.indexedDB = new IDBFactory();
  for (const [[where, name], size] of audio) await putMessengerBlob(where, name, new Blob([new Uint8Array(size)]));
  const state = defaultMessengerState();
  for (const [[where, name], size] of rows) (state[where] as unknown[]).push(item(where, name, size));
  if (aside.length > 0) {
    state.setAside = aside.map(([[where, name], reason]) => ({ kind: where, reason, at: 5, item: item(where, name, 77) }) as SetAsideSong);
  }
  return state;
}

async function storedAudio(): Promise<Record<string, number>> {
  const sizes: Record<string, number> = {};
  for (const where of KINDS) for (const name of await listMessengerBlobIds(where)) sizes[key(where, name)] = (await getMessengerBlob(where, name))!.size;
  return sizes;
}

/** Audio the vault says the user deleted, and does not list. Nothing else may ever be removed. */
const mayBeRemoved = ({ rows, aside }: Input) =>
  new Set(
    aside
      .filter(([[where, name], reason]) => reason === "deleted" && !rows.some(([at]) => at[0] === where && at[1] === name))
      .map(([[where, name]]) => key(where, name)),
  );

describe("fuzzing the check of stored songs against the vault", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });
  afterEach(() => vi.restoreAllMocks());

  it("removes only what the user deleted, loses track of nothing, and has nothing to do the second time", async () => {
    await fc.assert(
      fc.property(input, async (given) => {
        const state = await setUp(given);
        const listed = structuredClone(state);
        const before = await storedAudio();
        const removable = mayBeRemoved(given);

        const result = await reconcileMessengerAttachments(state);

        const after = await storedAudio();
        expect(after).toEqual(Object.fromEntries(Object.entries(before).filter(([at]) => !removable.has(at))));
        let missing = 0;
        for (const where of KINDS) {
          const expected = listed[where].map((row) => {
            const size = before[key(where, row.id)];
            if (size === undefined) missing += 1;
            return { ...row, sizeBytes: row.sizeBytes || (size ?? 0), ...(size === undefined ? { audioMissing: true } : {}) };
          });
          expect(state[where]).toEqual(expected);
        }
        const kept = state.setAside ?? [];
        const unlisted = Object.keys(after).filter((at) => !isListed(state, ...(at.split("/") as ["inbox", string])));
        expect(kept.map((song) => key(song.kind, song.item.id)).sort()).toEqual(unlisted.sort());
        const alreadyKnown = new Set((listed.setAside ?? []).map((song) => key(song.kind, song.item.id)));
        const found = kept.filter((song) => !alreadyKnown.has(key(song.kind, song.item.id)));
        expect(found.every((song) => song.reason === "unlisted" && song.item.sizeBytes === after[key(song.kind, song.item.id)])).toBe(true);
        expect(result).toEqual({ checked: true, missingAudio: missing, newlySetAside: found.length });

        const settled = structuredClone(state);
        expect(await reconcileMessengerAttachments(state)).toEqual({ checked: true, missingAudio: missing, newlySetAside: 0 });
        expect(state).toEqual(settled);
        expect(await storedAudio()).toEqual(after);
      }),
      runs(150),
    );
  }, FUZZ_TIMEOUT);

  it("changes nothing when the audio cannot be listed", async () => {
    await fc.assert(
      fc.property(input, async (given) => {
        const state = await setUp(given);
        const [listed, before] = [structuredClone(state), await storedAudio()];
        vi.spyOn(IDBObjectStore.prototype, "getAllKeys").mockImplementation(() => {
          throw new DOMException("damaged", "UnknownError");
        });
        expect(await reconcileMessengerAttachments(state)).toEqual({ checked: false, missingAudio: 0, newlySetAside: 0 });
        vi.restoreAllMocks();
        expect(state).toEqual(listed);
        expect(await storedAudio()).toEqual(before);
      }),
      runs(30),
    );
  }, FUZZ_TIMEOUT);

  it("removes only what the user deleted, and writes nothing into the emptied vault, when it locks at any moment", async () => {
    let interrupted = 0;
    await fc.assert(
      fc.property(input, fc.nat(60), async (given, moment) => {
        const state = await setUp(given);
        const before = await storedAudio();
        const removable = mayBeRemoved(given);
        let locked = false;
        let running = true;
        const lock = async () => {
          for (let i = 0; i < moment && running; i++) await new Promise((resolve) => setImmediate(resolve));
          if (!running) return;
          clearMessengerMemory(state);
          locked = true;
        };
        const locking = lock();
        const work = reconcileMessengerAttachments(state, () => {
          if (locked) throw new Error("locked");
        });
        await work.then(() => {}, (error: Error) => expect(error.message).toBe("locked"));
        running = false;
        await locking;
        if (locked) {
          interrupted += 1;
          expect(state).toEqual(defaultMessengerState());
        }
        const after = await storedAudio();
        for (const [at, size] of Object.entries(before)) if (!removable.has(at)) expect(after[at]).toBe(size);
      }),
      runs(200),
    );
    // Otherwise the moments above no longer fall inside the check, and this tests nothing.
    expect(interrupted).toBeGreaterThan(50);
  }, FUZZ_TIMEOUT);
});
