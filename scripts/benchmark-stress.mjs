import { performance } from "node:perf_hooks";
import { embedMessage, extractMessage } from "../src/lib/stego.ts";

const sampleRate = 44_100;
const channels = 2;
const seconds = 30;
const sampleCount = sampleRate * seconds * channels;
const samples = new Int16Array(sampleCount);
for (let i = 0; i < samples.length; i++) {
  samples[i] = ((i * 41) % 16001) - 8000;
}

const heapBefore = process.memoryUsage().heapUsed;
const t0 = performance.now();
const encoded = await embedMessage(samples, "Bounded v3 stress payload.", "stress-test-password");
const mid = performance.now();
const decoded = await extractMessage(encoded, "stress-test-password");
const t1 = performance.now();
const heapAfter = process.memoryUsage().heapUsed;

console.log(
  JSON.stringify({
    sampleCount,
    decodedOk: decoded === "Bounded v3 stress payload.",
    embedMs: Math.round(mid - t0),
    totalMs: Math.round(t1 - t0),
    heapDeltaBytes: heapAfter - heapBefore,
  }),
);