import { describe, expect, it } from "vitest";
import {
  assertSampleCountWithinLimits,
  embedMessage,
  extractMessage,
  MAX_SAMPLE_COUNT,
  StegoError,
} from "../src/lib/stego";

describe("v3 large-buffer stress", () => {
  const sampleRate = 44_100;
  const channels = 2;
  /** ~30 s stereo @ 44.1 kHz — CI timing budget; multi-minute files are supported up to `MAX_SAMPLE_COUNT`. */
  const seconds = 30;
  const sampleCount = sampleRate * seconds * channels;

  it("round-trips a short message within time and memory bounds", async () => {
    const samples = new Int16Array(sampleCount);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = ((i * 41) % 16001) - 8000;
    }
    const password = "stress-test-password";
    const message = "Bounded v3 stress payload.";

    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    const encoded = await embedMessage(samples, message, password);
    const mid = performance.now();
    const decoded = await extractMessage(encoded, password);
    const t1 = performance.now();
    const heapAfter = process.memoryUsage().heapUsed;

    expect(decoded).toBe(message);
    expect(t1 - t0).toBeLessThan(90_000);
    expect(heapAfter - heapBefore).toBeLessThan(512 * 1024 * 1024);
    expect(mid - t0).toBeLessThan(60_000);
  }, 120_000);

  it("rejects songs above MAX_SAMPLE_COUNT with a clear error", () => {
    expect(() => assertSampleCountWithinLimits(MAX_SAMPLE_COUNT + 1)).toThrow(StegoError);
    try {
      assertSampleCountWithinLimits(MAX_SAMPLE_COUNT + 1);
    } catch (error) {
      expect(error).toMatchObject({ code: "CAPACITY" });
      expect((error as StegoError).message).toMatch(/too long/i);
    }
  });
});