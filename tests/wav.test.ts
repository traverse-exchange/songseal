import { describe, expect, it } from "vitest";
import { encodeWav, parseWav } from "../src/lib/wav";

describe("WAV codec", () => {
  it("round-trips 16-bit PCM samples", () => {
    const samples = new Int16Array([0, 1, -1, 32767, -32768, 1234, -4321]);
    const wav = encodeWav({ sampleRate: 44100, channels: 1, samples });
    const parsed = parseWav(wav);
    expect(parsed.sampleRate).toBe(44100);
    expect(parsed.channels).toBe(1);
    expect(Array.from(parsed.samples)).toEqual(Array.from(samples));
  });

  it("rejects an impossible channel count before reserving memory for it", () => {
    // 128 KB of data in one-byte blocks would ask for 16 GB.
    const wav = new Uint8Array(encodeWav({ sampleRate: 44100, channels: 1, samples: new Int16Array(65_536) }));
    const view = new DataView(wav.buffer, wav.byteOffset);
    view.setUint16(22, 65_535, true);
    view.setUint16(32, 1, true);
    expect(() => parseWav(wav)).toThrow("Unsupported channel count.");
  });
});
