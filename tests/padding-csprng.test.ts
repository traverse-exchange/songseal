import { describe, expect, it } from "vitest";
import { domainSeed, pseudoRandomPadDrbg } from "../src/lib/prng";
import { embedMessageV3Legacy, extractMessage } from "../src/lib/stego";

function legacyMulberryPad(length: number, padSeed: Uint8Array): Uint8Array {
  let state = 0;
  for (let i = 0; i < padSeed.length; i++) {
    state = Math.imul(state ^ padSeed[i]!, 0x85eb_ca6b);
  }
  const out = new Uint8Array(length);
  let a = state | 0;
  for (let i = 0; i < length; i++) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = (t ^ (t >>> 14)) >>> 24;
  }
  return out;
}

describe("v3 padding CSPRNG", () => {
  it("produces high-entropy pad bytes distinct from legacy 32-bit PRNG", async () => {
    const seed = await domainSeed("songseal.pad.v3", new Uint8Array(32).fill(7));
    const legacy = legacyMulberryPad(64, seed);
    const csprng = await pseudoRandomPadDrbg(64, seed);
    expect(csprng).not.toEqual(legacy);
    expect(new Set(csprng).size).toBeGreaterThan(40);
  });

  it("round-trips v3 after CSPRNG padding upgrade", async () => {
    const samples = new Int16Array(4096);
    for (let i = 0; i < samples.length; i++) samples[i] = (i * 3) % 16000 - 8000;
    const message = "padding-upgrade-roundtrip";
    const password = "padding-test-password";
    const encoded = await embedMessageV3Legacy(samples, message, password);
    expect(await extractMessage(encoded, password)).toBe(message);
  });
});