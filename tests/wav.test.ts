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
});
