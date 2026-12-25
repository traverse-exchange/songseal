import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bytesToBase64, concatBytes } from "../../src/lib/bytes";
import { IndexBitmap } from "../../src/lib/index-bitmap";
import { forEachScatterIndexKeystream, forEachScatterIndexV2, selectUniqueIndicesKeystream, selectUniqueIndicesSync, sha256 } from "../../src/lib/prng";
import { Sha256Counter } from "../../src/lib/sha256-counter";
import { FUZZ_TIMEOUT, runs } from "./config";

const seeds = fc.uint8Array({ minLength: 32, maxLength: 32 });
const bigEndian = (value: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, false);
  return bytes;
};

/** Written from SPECIFICATION.md with WebCrypto, sharing nothing with the app but its rules. */
async function specifiedOrder(sampleCount: number, count: number, seed: Uint8Array, taken: Set<number>): Promise<number[]> {
  const limit = Math.floor(2 ** 32 / sampleCount) * sampleCount;
  const used = new Set(taken);
  const order: number[] = [];
  for (let counter = 0; order.length < count; counter++) {
    const block = new DataView((await sha256(concatBytes(seed, bigEndian(counter)))).buffer);
    for (let at = 0; at < 32 && order.length < count; at += 4) {
      const value = block.getUint32(at, false);
      const index = value % sampleCount;
      if (value >= limit || used.has(index)) continue;
      used.add(index);
      order.push(index);
    }
  }
  return order;
}

function collect(forEach: typeof forEachScatterIndexKeystream, sampleCount: number, count: number, seed: Uint8Array, taken: Set<number>): number[] {
  const bitmap = new IndexBitmap(sampleCount);
  bitmap.markAll(taken);
  const order: number[] = [];
  forEach(sampleCount, count, seed, bitmap, (index, position) => {
    expect(position).toBe(order.length);
    order.push(index);
  });
  return order;
}

/** A song length, samples already taken, and how many of the rest to use, which is often all of them. */
const layout = fc.integer({ min: 1, max: 3000 }).chain((sampleCount) =>
  fc
    .tuple(fc.uniqueArray(fc.nat(sampleCount - 1), { maxLength: 128 }), fc.oneof(fc.constant(1), fc.double({ min: 0, max: 1, noNaN: true })))
    .map(([taken, share]) => ({ sampleCount, taken: new Set(taken), count: Math.floor((sampleCount - taken.length) * share) })),
);

describe("choosing which samples carry the message", () => {
  it("computes the same SHA-256 as WebCrypto", async () => {
    const counters = fc.oneof(fc.constantFrom(0, 1, 0x7fffffff, 0x80000000, 0xffffffff), fc.integer({ min: 0, max: 0xffffffff }));
    await fc.assert(
      fc.property(seeds, fc.array(counters, { minLength: 1, maxLength: 4 }), async (seed, sequence) => {
        const hash = new Sha256Counter(seed);
        for (const counter of sequence) {
          hash.digest(counter);
          const expected = new DataView((await sha256(concatBytes(seed, bigEndian(counter)))).buffer);
          expect([...hash.words]).toEqual(Array.from({ length: 8 }, (_, i) => expected.getUint32(i * 4, false)));
        }
      }),
      runs(500),
    );
    expect(() => new Sha256Counter(new Uint8Array(31))).toThrow(/32 bytes/);
  }, FUZZ_TIMEOUT);

  it("follows the specified order, up to a completely full song", async () => {
    await fc.assert(
      fc.property(seeds, layout, async (seed, { sampleCount, count, taken }) => {
        expect(collect(forEachScatterIndexKeystream, sampleCount, count, seed, taken)).toEqual(await specifiedOrder(sampleCount, count, seed, taken));
      }),
      runs(60),
    );
  }, FUZZ_TIMEOUT);

  it("skips a number exactly at the limit, which would make the first sample likelier", async () => {
    // Found by search: with this seed and song length, draw 9,170 is that number.
    const seed = new Uint8Array(32);
    expect(collect(forEachScatterIndexKeystream, 291_487, 9_500, seed, new Set())).toEqual(await specifiedOrder(291_487, 9_500, seed, new Set()));
  });

  it("uses each sample at most once and never one that is taken, in the v2 order too", async () => {
    await fc.assert(
      fc.property(seeds, layout, (seed, { sampleCount, count, taken }) => {
        const order = collect(forEachScatterIndexV2, sampleCount, count, seed, taken);
        expect(order).toHaveLength(count);
        expect(new Set(order).size).toBe(count);
        expect(order.every((index) => index >= 0 && index < sampleCount && !taken.has(index))).toBe(true);
      }),
      runs(200),
    );
  }, FUZZ_TIMEOUT);

  it("refuses to use more samples than are left", () => {
    const seed = new Uint8Array(32);
    for (const forEach of [forEachScatterIndexKeystream, forEachScatterIndexV2]) {
      expect(() => collect(forEach, 10, 11, seed, new Set())).toThrow(/too short/);
      expect(() => collect(forEach, 10, 10, seed, new Set([3]))).toThrow(/Unable to scatter/);
      expect(collect(forEach, 0, 0, seed, new Set())).toEqual([]);
      expect(() => collect(forEach, 10, -1, seed, new Set())).toThrow(/non-negative/);
    }
    for (const select of [selectUniqueIndicesKeystream, selectUniqueIndicesSync]) {
      expect(select(10, 9, seed, new Set([3]))).toHaveLength(9);
      expect(() => select(10, 10, seed, new Set([3]))).toThrow(/too short/);
    }
  });

  it("writes the same base64 as Node", async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.nat(100), fc.integer({ min: 12_200, max: 12_400 }), fc.constantFrom(24_576, 40_000)), fc.nat(255), (length, start) => {
        const bytes = Uint8Array.from({ length }, (_, i) => start + i * 7);
        expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
      }),
      runs(100),
    );
  }, FUZZ_TIMEOUT);
});
