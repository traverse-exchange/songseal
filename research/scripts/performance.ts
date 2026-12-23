/**
 * Time and memory for one job in a fresh Node process.
 * Usage: node performance.mjs SECONDS MESSAGE_BYTES     (prints one JSON line)
 */
import { performance } from "node:perf_hooks";
import { embedMessage, extractMessage } from "../../src/lib/stego";

const seconds = Number(process.argv[2]);
const bytes = Number(process.argv[3]);
const samples = new Int16Array(seconds * 88200);
for (let i = 0, s = 1; i < samples.length; i++) {
  s = (Math.imul(s, 1103515245) + 12345) | 0;
  samples[i] = (s >> 16) / 2;
}
const rss = () => Math.round(process.resourceUsage().maxRSS / 1024);
const before = rss();
const message = "m".repeat(bytes);
const time = async (job: () => Promise<unknown>) => {
  const t = performance.now();
  await job();
  return Math.round(performance.now() - t);
};
let sealed: Int16Array = samples;
const sealMs = await time(async () => { sealed = await embedMessage(samples, message, "performance-password"); });
const openMs = await time(async () => {
  if ((await extractMessage(sealed, "performance-password")) !== message) throw new Error("mismatch");
});
const wrongPasswordMs = await time(() => extractMessage(sealed, "not-the-password").then(
  () => { throw new Error("opened"); }, () => undefined));
console.log(JSON.stringify({ seconds, bytes, sealMs, openMs, wrongPasswordMs, pcmMiB: Math.round(samples.byteLength / 2 ** 20), peakMiBBefore: before, peakMiB: rss() }));
