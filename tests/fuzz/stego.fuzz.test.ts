import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bytesToBits, concatBytes, crc32, toArrayBuffer, utf8Bytes, utf8Text } from "../../src/lib/bytes";
import { deriveMessageKeys } from "../../src/lib/crypto";
import { IndexBitmap } from "../../src/lib/index-bitmap";
import { domainSeed, forEachScatterIndexKeystream, selectUniqueIndicesKeystream, selectUniqueIndicesSync } from "../../src/lib/prng";
import {
  embedMessage,
  extractMessage,
  HEADER_BITS,
  MAGIC,
  maxMessageBytes,
  maxPayloadBytesV4,
  samplesDifferOnlyInLsb,
  saltPositionsV2,
  saltPositionsV3,
  saltPositionsV4,
  StegoError,
} from "../../src/lib/stego";
import { FUZZ_TIMEOUT, runs } from "./config";

/** The format does not depend on the PBKDF2 cost, and the real one would allow only a few inputs a second. */
const COST = 1;

const song = (min: number, max: number) =>
  fc.tuple(fc.integer({ min, max }), fc.integer()).map(([length, noise]) => {
    let state = noise | 1;
    return Int16Array.from({ length }, () => {
      state = Math.imul(state ^ (state >>> 13), 0x5bd1e995) + 0x6d2b79f5;
      return state >> 16;
    });
  });
const text = (maxLength: number) => fc.string({ unit: "binary", minLength: 1, maxLength });

async function outcome(samples: Int16Array, password: string): Promise<{ message: string } | { refused: string }> {
  try {
    return { message: await extractMessage(samples, password, COST) };
  } catch (error) {
    if (error instanceof StegoError) return { refused: error.code };
    throw error;
  }
}

const setBits = (samples: Int16Array, slots: ArrayLike<number>, bytes: Uint8Array) =>
  bytesToBits(bytes).forEach((bit, i) => {
    samples[slots[i]!] = (samples[slots[i]!]! & ~1) | bit;
  });

/** Seals bytes of the attacker's choosing the way each format does, as someone who knows the password could. */
async function forge(version: 2 | 3 | 4, samples: Int16Array, password: string, inner: Uint8Array, claimed: number | null): Promise<Int16Array> {
  const salt = new Uint8Array(16).fill(7);
  const iv = new Uint8Array(12).fill(9);
  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, COST);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, toArrayBuffer(inner)));
  const prefix = new Uint8Array(4);
  new DataView(prefix.buffer).setUint32(0, claimed ?? iv.length + sealed.length, true);
  const wire = concatBytes(prefix, iv, sealed).slice(0, maxPayloadBytesV4(samples.length));
  const out = samples.slice();
  const saltSlots = await { 2: saltPositionsV2, 3: saltPositionsV3, 4: saltPositionsV4 }[version](out.length);
  setBits(out, saltSlots, salt);
  const seed = await domainSeed(`songseal.payload.v${version}`, stegoKey);
  if (version === 2) {
    setBits(out, selectUniqueIndicesSync(out.length, wire.length * 8, seed, new Set(saltSlots)), wire);
    return out;
  }
  const reserved = new IndexBitmap(out.length);
  reserved.markAll(saltSlots);
  const slots: number[] = [];
  forEachScatterIndexKeystream(out.length, wire.length * 8, seed, reserved, (index) => void slots.push(index));
  setBits(out, slots, wire);
  return out;
}

const uint32 = fc.oneof(fc.nat(64), fc.nat(2000), fc.constantFrom(0x7fffffff, 0x80000000, 0xfffffffb, 0xffffffff), fc.integer({ min: 0, max: 0xffffffff }));

describe("fuzzing the hidden message format", () => {
  it("gives back any message that fits, touches only the lowest bits, and leaves the song it was given alone", async () => {
    await fc.assert(
      fc.property(song(700, 6000), text(120), text(40), async (samples, message, password) => {
        const before = samples.slice();
        const fits = utf8Bytes(message).length <= maxMessageBytes(samples.length);
        try {
          const sealed = await embedMessage(samples, message, password, COST);
          expect(fits).toBe(true);
          expect(samplesDifferOnlyInLsb(samples, sealed)).toBe(true);
          // What UTF-8 cannot carry comes back changed, and the app's own check then refuses to save it.
          expect(await outcome(sealed, password)).toEqual({ message: utf8Text(utf8Bytes(message)) });
        } catch (error) {
          if (!(error instanceof StegoError)) throw error;
          expect(error.code).toBe("CAPACITY");
          expect(fits).toBe(false);
        }
        expect(samples).toEqual(before);
      }),
      runs(300),
    );
  }, FUZZ_TIMEOUT);

  it("refuses any song without a message, of any length", async () => {
    await fc.assert(
      fc.property(fc.oneof(song(0, 600), song(0, 6000)), text(40), async (samples, password) => {
        expect(await outcome(samples, password)).toHaveProperty("refused");
      }),
      runs(300),
    );
  }, FUZZ_TIMEOUT);

  it("never shows anything but the real message from a damaged or cut song", async () => {
    await fc.assert(
      fc.property(song(1000, 4000), text(60), fc.array(fc.nat(3999), { minLength: 1, maxLength: 40 }), fc.nat(5), async (samples, message, flips, cut) => {
        const sealed = await embedMessage(samples, message, "pw", COST);
        for (const index of flips) if (index < sealed.length) sealed[index]! ^= 1;
        const result = await outcome(sealed.subarray(0, sealed.length - cut), "pw");
        if ("message" in result) expect(result.message).toBe(utf8Text(utf8Bytes(message)));
        else expect(result.refused).toBe("AUTH_FAILED");
        if (cut > 0) expect(result).toHaveProperty("refused");
      }),
      runs(200),
    );
  }, FUZZ_TIMEOUT);

  it("copes with contents forged by someone who knows the password", async () => {
    const inner = fc.oneof(
      fc.uint8Array({ maxLength: 60 }),
      fc.tuple(fc.nat(6), fc.nat(2), fc.oneof(fc.nat(50), uint32), fc.uint8Array({ maxLength: 40 })).map(([version, depth, length, body]) => {
        const head = new Uint8Array(6);
        head.set([version, depth]);
        new DataView(head.buffer).setUint32(2, length, true);
        return concatBytes(head, body);
      }),
    );
    await fc.assert(
      fc.property(fc.constantFrom(2, 3, 4), song(1000, 3000), inner, fc.option(uint32, { freq: 1 }), async (version, samples, contents, claimed) => {
        const result = await outcome(await forge(version, samples, "pw", contents, claimed), "pw");
        if (!("message" in result)) return;
        // Accepted, so the version, depth and length inside must all have been right.
        const length = new DataView(contents.buffer, contents.byteOffset).getUint32(2, true);
        expect([contents[0], contents[1]]).toEqual([version, 1]);
        expect(6 + length).toBeLessThanOrEqual(contents.length);
        expect(result.message).toBe(utf8Text(contents.subarray(6, 6 + length)));
      }),
      runs(400),
    );
  }, FUZZ_TIMEOUT);

  it("copes with a forged v1 header, which needs no password", async () => {
    await fc.assert(
      fc.property(song(HEADER_BITS, 3000), fc.nat(3), fc.nat(3), uint32, fc.boolean(), async (samples, version, depth, length, goodSum) => {
        const header = new Uint8Array(42);
        header.set(MAGIC);
        header.set([version, depth], 4);
        const view = new DataView(header.buffer);
        view.setUint32(34, length, true);
        view.setUint32(38, crc32(header.subarray(0, 38)) ^ (goodSum ? 0 : 1), true);
        setBits(samples, selectUniqueIndicesKeystream(samples.length, HEADER_BITS, await domainSeed("songseal.header.v1")), header);
        expect(await outcome(samples, "pw")).toHaveProperty("refused");
      }),
      runs(300),
    );
  }, FUZZ_TIMEOUT);
});
