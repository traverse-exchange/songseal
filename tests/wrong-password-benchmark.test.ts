import { describe, expect, it } from "vitest";
import { embedMessage, extractMessage, StegoError } from "../src/lib/stego";


describe("wrong-password decode benchmark", () => {
  const sampleRate = 44_100;
  const channels = 2;
  const seconds = 30;
  const sampleCount = sampleRate * seconds * channels;

  it("rejects a wrong password within tight time and memory bounds on a 30s stereo v4 track", async () => {
    const samples = new Int16Array(sampleCount);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = ((i * 41) % 16001) - 8000;
    }
    const password = "correct-horse-battery";
    const encoded = await embedMessage(samples, "short secret", password);

    if (global.gc) {
      global.gc();
    }
    const heapBefore = process.memoryUsage().heapUsed;
    const rssBefore = process.memoryUsage().rss;
    const t0 = performance.now();
    await expect(extractMessage(encoded, "wrong-password")).rejects.toBeInstanceOf(StegoError);
    const elapsedMs = performance.now() - t0;
    const heapAfter = process.memoryUsage().heapUsed;
    const rssAfter = process.memoryUsage().rss;
    const heapDeltaMiB = Math.max(0, heapAfter - heapBefore) / (1024 * 1024);
    const peakRssMiB = Math.max(rssBefore, rssAfter) / (1024 * 1024);

    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        benchmark: "wrong-password-30s-stereo-v4",
        elapsedMs: Math.round(elapsedMs),
        heapDeltaMiB: Number(heapDeltaMiB.toFixed(2)),
        peakRssMiB: Number(peakRssMiB.toFixed(2)),
      }),
    );

    expect(elapsedMs).toBeLessThan(12_000);
    expect(heapDeltaMiB).toBeLessThan(80);
    expect(peakRssMiB).toBeLessThan(280);
  }, 120_000);
});