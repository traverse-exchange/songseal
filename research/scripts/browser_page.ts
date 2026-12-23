/** Runs inside the browser: the app's own code, called from browser.ts. */
import { decodeAudioFile } from "../../src/lib/audio-decode";
import { embedMessage, extractMessage } from "../../src/lib/stego";
import { parseWav } from "../../src/lib/wav";
import { CASES, sealCase } from "./interop_cases";

const hex = async (b: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource)), (v) => v.toString(16).padStart(2, "0")).join("");

Object.assign(window, {
  /** Import a file as the Encrypt tab does and compare it with reference 16-bit samples. */
  async importFile(url: string, referenceUrl: string) {
    const reference = parseWav(await (await fetch(referenceUrl)).arrayBuffer());
    try {
      const got = await decodeAudioFile(new File([await (await fetch(url)).arrayBuffer()], "x"));
      const same = got.sampleRate === reference.sampleRate && got.channels === reference.channels && got.samples.length === reference.samples.length;
      let changed = 0, max = 0;
      if (same) for (let i = 0; i < got.samples.length; i++) {
        const d = Math.abs(got.samples[i]! - reference.samples[i]!);
        if (d) changed++;
        if (d > max) max = d;
      }
      return { rate: got.sampleRate, channels: got.channels, frames: got.samples.length / got.channels, referenceFrames: reference.samples.length / reference.channels,
        changedPct: same ? Number((100 * changed / got.samples.length).toFixed(3)) : null, maxStep: same ? max : null };
    } catch (e) {
      return { error: (e as Error).message };
    }
  },
  async interop() {
    const hashes: Record<string, string> = {};
    for (const c of CASES) {
      const wav = await sealCase(c);
      if ((await extractMessage(parseWav(wav).samples, c.password)) !== c.message) throw new Error(c.name);
      hashes[c.name] = await hex(wav);
    }
    return hashes;
  },
  async open(url: string, password: string) {
    return extractMessage(parseWav(await (await fetch(url)).arrayBuffer()).samples, password);
  },
  async timing(seconds: number, bytes: number) {
    const samples = new Int16Array(seconds * 88200);
    for (let i = 0, s = 1; i < samples.length; i++) {
      s = (Math.imul(s, 1103515245) + 12345) | 0;
      samples[i] = (s >> 16) / 2;
    }
    const message = "m".repeat(bytes);
    const t0 = performance.now();
    const sealed = await embedMessage(samples, message, "performance-password");
    const t1 = performance.now();
    if ((await extractMessage(sealed, "performance-password")) !== message) throw new Error("mismatch");
    const t2 = performance.now();
    await extractMessage(sealed, "not-the-password").then(() => { throw new Error("opened"); }, () => undefined);
    const t3 = performance.now();
    return { seconds, bytes, sealMs: Math.round(t1 - t0), openMs: Math.round(t2 - t1), wrongPasswordMs: Math.round(t3 - t2) };
  },
});
