import { bytesToBits, concatBytes, toArrayBuffer } from "../../src/lib/bytes";
import { deriveMessageKeys } from "../../src/lib/crypto";
import { IndexBitmap } from "../../src/lib/index-bitmap";
import { domainSeed, forEachScatterIndexKeystream, selectUniqueIndicesSync } from "../../src/lib/prng";
import { maxPayloadBytesV4, saltPositionsV2, saltPositionsV3, saltPositionsV4 } from "../../src/lib/stego";

export const setBits = (samples: Int16Array, slots: ArrayLike<number>, bytes: Uint8Array) =>
  bytesToBits(bytes).forEach((bit, i) => {
    samples[slots[i]!] = (samples[slots[i]!]! & ~1) | bit;
  });

/** Seals bytes of the attacker's choosing the way each format does, as someone who knows the password could. */
export async function forge(
  version: 2 | 3 | 4,
  samples: Int16Array,
  password: string,
  inner: Uint8Array,
  claimed: number | null,
  iterations = 1,
): Promise<Int16Array> {
  const salt = new Uint8Array(16).fill(7);
  const iv = new Uint8Array(12).fill(9);
  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);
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
  await forEachScatterIndexKeystream(out.length, wire.length * 8, seed, reserved, (index) => void slots.push(index));
  setBits(out, slots, wire);
  return out;
}
