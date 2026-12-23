/**
 * Run the app's audio import, interoperability and timing checks in Chromium.
 * Usage: node browser.mjs WORKDIR SCRIPTDIR OUT.json
 * Needs ffmpeg and Playwright. CHROMIUM overrides the browser path.
 */
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Page } from "playwright";

const [work, scripts, out] = process.argv.slice(2) as [string, string, string];
const dir = `${work}/browser`;
mkdirSync(dir, { recursive: true });
const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

// A quiet-to-loud stereo recording, cut from the corpus at full scale so the scaling error is visible.
const covers = JSON.parse(readFileSync(`${work}/covers.json`, "utf8")) as Array<{ id: string; class: string }>;
const source = `${work}/in/${covers.find((c) => c.class === "lossydecoded")!.id}.wav`;
const ref = (name: string, ...args: string[]) => { ff("-i", source, ...args, "-c:a", "pcm_s16le", `${dir}/${name}.wav`); return name; };
ref("ref44");
const peak = Number(/max_volume: (-?[\d.]+) dB/.exec(execFileSync("sh", ["-c", `ffmpeg -hide_banner -i ${dir}/ref44.wav -af volumedetect -f null - 2>&1`]).toString())![1]);
ref("ref44", "-af", `volume=${-peak - 0.1}dB`);
for (const [name, rate] of [["ref48", 48000], ["ref96", 96000], ["ref22", 22050]] as const)
  ff("-i", `${dir}/ref44.wav`, "-ar", String(rate), "-c:a", "pcm_s16le", `${dir}/${name}.wav`);
ff("-i", `${dir}/ref44.wav`, "-af", "pan=5.1|c0=c0|c1=c1|c2=c0|c3=c1|c4=c0|c5=c1", "-c:a", "pcm_s16le", `${dir}/ref51.wav`);

const INPUTS: Array<[string, string, string, string[]]> = [
  ["WAV 16-bit 44.1 kHz", "ref44", "wav", ["-c:a", "pcm_s16le"]],
  ["WAV 16-bit 96 kHz", "ref96", "wav", ["-c:a", "pcm_s16le"]],
  ["WAV 24-bit", "ref44", "wav", ["-c:a", "pcm_s24le"]],
  ["WAV 32-bit float", "ref44", "wav", ["-c:a", "pcm_f32le"]],
  ["WAV 64-bit float", "ref44", "wav", ["-c:a", "pcm_f64le"]],
  ["WAV mu-law", "ref44", "wav", ["-c:a", "pcm_mulaw"]],
  ["AIFF 16-bit", "ref44", "aiff", ["-c:a", "pcm_s16be"]],
  ["FLAC 16-bit 44.1 kHz", "ref44", "flac", ["-c:a", "flac"]],
  ["FLAC 16-bit 48 kHz", "ref48", "flac", ["-c:a", "flac"]],
  ["FLAC 16-bit 96 kHz", "ref96", "flac", ["-c:a", "flac"]],
  ["FLAC 16-bit 22.05 kHz", "ref22", "flac", ["-c:a", "flac"]],
  ["FLAC 16-bit 5.1", "ref51", "flac", ["-c:a", "flac"]],
  ["MP3 320 kbit/s", "ref44", "mp3", ["-c:a", "libmp3lame", "-b:a", "320k"]],
  ["Ogg Vorbis", "ref44", "ogg", ["-c:a", "libvorbis", "-q:a", "8"]],
  ["Opus", "ref48", "opus", ["-c:a", "libopus", "-b:a", "256k"]],
  ["AAC in M4A", "ref44", "m4a", ["-c:a", "aac", "-b:a", "256k"]],
  ["ALAC in M4A", "ref44", "m4a", ["-c:a", "alac"]],
];

const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url!, "http://x").pathname);
  if (path === "/") return void res.setHeader("content-type", "text/html").end("<!doctype html><script type=module src=/browser_page.mjs></script>");
  const file = /^\/[\w-]+\.mjs$/.test(path) ? `${scripts}${path}` : `${work}${path}`;
  if (path.includes("..") || !existsSync(file)) return void res.writeHead(404).end();
  if (file.endsWith(".mjs")) res.setHeader("content-type", "text/javascript");
  createReadStream(file).pipe(res);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page: Page = await browser.newPage();
page.setDefaultTimeout(600_000);
const call = (fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as unknown as Record<string, (...x: unknown[]) => unknown>)[f as string]!(...(a as unknown[])), [fn, args] as const);
page.on("pageerror", (e) => console.error("page error:", e.message));
await page.goto(url);
await page.waitForFunction(() => "timing" in window, undefined, { timeout: 15_000 });

const results: Record<string, unknown> = {
  browser: `Chromium ${browser.version()}`,
  deviceRate: await page.evaluate(() => { const c = new AudioContext(); const r = c.sampleRate; void c.close(); return r; }),
};
const imports: Record<string, unknown> = {};
for (const [n, [name, refName, ext, args]] of INPUTS.entries()) {
  ff("-i", `${dir}/${refName}.wav`, ...args, `${dir}/in${n}.${ext}`);
  imports[name] = await call("importFile", `/browser/in${n}.${ext}`, `/browser/${refName}.wav`);
}
results.imports = imports;
results.interopHashes = await call("interop");
if (existsSync(`${dir}/from-python.wav`)) results.opensPythonFile = await call("open", "/browser/from-python.wav", "interop");
if (existsSync(`${work}/interop/stereo-44k.wav`)) results.opensNodeFile = await call("open", "/interop/stereo-44k.wav", "pässwörd 🔑");
const timing: unknown[] = [];
for (const [s, b] of [[30, 100], [180, 100], [300, 100], [1800, 100], [180, 10_000], [180, 100_000]]) timing.push(await call("timing", s, b));
results.timing = timing;
await browser.close();
server.close();
writeFileSync(out, JSON.stringify(results, null, 1) + "\n");
