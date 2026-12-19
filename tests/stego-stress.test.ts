import { describe, expect, it } from "vitest";
import {
  assertSampleCountWithinLimits,
  embedMessage,
  extractMessage,
  MAX_SAMPLE_COUNT,
  StegoError,
} from "../src/lib/stego";

describe("v4 large-buffer stress", () => {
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
    const embedMs = mid - t0;
    const totalMs = t1 - t0;
    const heapDelta = heapAfter - heapBefore;
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        benchmark: "v4-stress-30s-stereo",
        embedMs: Math.round(embedMs),
        totalMs: Math.round(totalMs),
        heapDeltaBytes: heapDelta,
      }),
    );
    expect(totalMs).toBeLessThan(45_000);
    expect(heapDelta).toBeLessThan(120 * 1024 * 1024);
    expect(embedMs).toBeLessThan(30_000);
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