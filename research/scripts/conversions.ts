/**
 * Which file conversions keep the hidden message?
 * Usage: node conversions.mjs WORKDIR OUT.json      (needs ffmpeg)
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { decodeEncodedWav } from "../../src/lib/audio-decode";
import { embedMessage, extractMessage } from "../../src/lib/stego";
import { encodeWav, parseWav } from "../../src/lib/wav";

const [work, out] = process.argv.slice(2) as [string, string];
const dir = `${work}/conv`;
mkdirSync(dir, { recursive: true });
const MESSAGE = "Conversion test message.";
const PASSWORD = "conversion-password";
const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

// name, file extension, ffmpeg arguments, extra arguments when converting back
const CONVERSIONS: Array<[string, string, string[]]> = [
  ["copy with title tags", "wav", ["-c:a", "pcm_s16le", "-metadata", "title=Test", "-metadata", "artist=Test"]],
  ["FLAC 16-bit", "flac", ["-c:a", "flac"]],
  ["ALAC", "m4a", ["-c:a", "alac"]],
  ["WavPack", "wv", ["-c:a", "wavpack"]],
  ["AIFF 16-bit", "aiff", ["-c:a", "pcm_s16be"]],
  ["WAV 24-bit", "wav", ["-c:a", "pcm_s24le"]],
  ["WAV 32-bit float", "wav", ["-c:a", "pcm_f32le"]],
  ["volume down 0.1 dB", "wav", ["-af", "volume=-0.1dB", "-c:a", "pcm_s16le"]],
  ["volume down 6.02 dB (half)", "wav", ["-af", "volume=0.5", "-c:a", "pcm_s16le"]],
  ["dithered on export (24 to 16-bit)", "wav", ["-af", "aresample=osf=s32,aresample=osf=s16:dither_method=triangular", "-c:a", "pcm_s16le"]],
  ["trim 0.1 s from the end", "wav", ["-af", "areverse,atrim=start=0.1,areverse", "-c:a", "pcm_s16le"]],
  ["resampled to 48 kHz", "wav", ["-ar", "48000", "-c:a", "pcm_s16le"]],
  ["WAV 8-bit", "wav", ["-c:a", "pcm_u8"]],
  ["MP3 320 kbit/s", "mp3", ["-c:a", "libmp3lame", "-b:a", "320k"]],
  ["AAC 256 kbit/s", "m4a", ["-c:a", "aac", "-b:a", "256k"]],
  ["Ogg Vorbis quality 10", "ogg", ["-c:a", "libvorbis", "-q:a", "10"]],
  ["Opus 256 kbit/s", "opus", ["-c:a", "libopus", "-b:a", "256k"]],
];

async function direct(path: string): Promise<string> {
  try {
    const pcm = await decodeEncodedWav(new File([readFileSync(path)], "x"));
    return (await extractMessage(pcm.samples, PASSWORD)) === MESSAGE ? "opens" : "WRONG TEXT";
  } catch (e) {
    return `refused: ${(e as Error).message}`;
  }
}

const covers = JSON.parse(readFileSync(`${work}/covers.json`, "utf8")) as Array<{ id: string; class: string }>;
const picked = ["lossydecoded", "lossless16", "speech8k"].flatMap((c) => covers.filter((v) => v.class === c).slice(0, 3));
const results: Record<string, { file: Record<string, number>; backTo16BitWav: Record<string, number> }> = {};
for (const c of picked) {
  const pcm = parseWav(readFileSync(`${work}/in/${c.id}.wav`));
  const sealed = `${dir}/${c.id}.sealed.wav`;
  writeFileSync(sealed, encodeWav({ ...pcm, samples: await embedMessage(pcm.samples, MESSAGE, PASSWORD) }));
  if ((await direct(sealed)) !== "opens") throw new Error("sealed file does not open");
  for (const [n, [name, ext, args]] of CONVERSIONS.entries()) {
    const converted = `${dir}/${c.id}.${n}.${ext}`;
    const back = `${dir}/${c.id}.${n}.back.wav`;
    let a: string, b: string;
    try {
      ff("-i", sealed, ...args, converted);
      ff("-i", converted, "-c:a", "pcm_s16le", back);
      a = await direct(converted);
      b = await direct(back);
    } catch (e) {
      a = b = `converter failed: ${String((e as Error).message).split("\n")[1] ?? ""}`;
    }
    const r = (results[name] ??= { file: {}, backTo16BitWav: {} });
    r.file[a] = (r.file[a] ?? 0) + 1;
    r.backTo16BitWav[b] = (r.backTo16BitWav[b] ?? 0) + 1;
  }
}
writeFileSync(out, JSON.stringify({ covers: picked.map((p) => p.id), results }, null, 1) + "\n");
