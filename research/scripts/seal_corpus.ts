/**
 * Seal every cover with the repository's own encoder.
 * Usage: node seal_corpus.mjs WORKDIR SHARD SHARDS
 * Writes WORKDIR/pcm/<id>.i16 (what Songseal reads from the cover) and
 * WORKDIR/lsb/<id>.<condition>.bin (packed low bits after sealing).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  embedMessage,
  embedMessageV2Legacy,
  extractLsbStream,
  maxMessageBytes,
  samplesDifferOnlyInLsb,
} from "../../src/lib/stego";
import { parseWav } from "../../src/lib/wav";

const [work, shardText, shardsText] = process.argv.slice(2) as [string, string, string];
const shard = Number(shardText);
const shards = Number(shardsText);
// Iterations change only how slow guessing is. Key bytes stay uniform, so the
// marks left in the audio have the same distribution as with 600,000.
const ITERATIONS = 1000;

const CONDITIONS: Array<{ name: string; bytes: (max: number) => number; legacy?: boolean }> = [
  { name: "v4-100B", bytes: () => 100 },
  { name: "v4-1000B", bytes: () => 1000 },
  { name: "v4-10pct", bytes: (max) => Math.floor(max * 0.1) },
  { name: "v4-50pct", bytes: (max) => Math.floor(max * 0.5) },
  { name: "v2-100B", bytes: () => 100, legacy: true },
];

function stream(label: string, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0, n = 0; i < length; n++) {
    const block = createHash("sha256").update(`${label}|${n}`).digest();
    for (let j = 0; j < 32 && i < length; j++) out[i++] = block[j]!;
  }
  return out;
}

function packBits(bits: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i++) out[i >> 3]! |= bits[i]! << (7 - (i & 7));
  return out;
}

mkdirSync(`${work}/pcm`, { recursive: true });
mkdirSync(`${work}/lsb`, { recursive: true });
const covers = JSON.parse(readFileSync(`${work}/covers.json`, "utf8")) as Array<{ id: string }>;
const meta: unknown[] = [];
for (let i = shard; i < covers.length; i += shards) {
  const { id } = covers[i]!;
  const pcm = parseWav(readFileSync(`${work}/in/${id}.wav`));
  const cover = pcm.samples;
  writeFileSync(`${work}/pcm/${id}.i16`, new Uint8Array(cover.buffer, cover.byteOffset, cover.byteLength));
  const max = maxMessageBytes(cover.length);
  const conditions: Record<string, number> = {};
  for (const c of CONDITIONS) {
    const bytes = c.bytes(max);
    if (bytes < 1 || bytes > max) continue;
    conditions[c.name] = bytes;
    const file = `${work}/lsb/${id}.${c.name}.bin`;
    if (existsSync(file)) continue;
    const label = `songseal-research|${id}|${c.name}`;
    const message = Array.from(stream(`${label}|msg`, bytes), (b) => String.fromCharCode(32 + (b % 95))).join("");
    const entropy = { salt: stream(`${label}|salt`, 16), iv: stream(`${label}|iv`, 12) };
    const seal = c.legacy ? embedMessageV2Legacy : embedMessage;
    const sealed = await seal(cover, message, "research-password", ITERATIONS, entropy);
    if (!samplesDifferOnlyInLsb(cover, sealed)) throw new Error(`${id} ${c.name}: changed more than the low bit`);
    writeFileSync(file, packBits(extractLsbStream(sealed)));
  }
  meta.push({ id, rate: pcm.sampleRate, channels: pcm.channels, samples: cover.length, conditions });
}
writeFileSync(`${work}/meta-${shard}.json`, JSON.stringify(meta));
