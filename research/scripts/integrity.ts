/**
 * Does the message always come back exactly, and is damage always refused?
 * Usage: node integrity.mjs OUT.json
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import {
  embedMessage, extractLsbStream, extractMessage, maxMessageBytes, StegoError,
} from "../../src/lib/stego";

const FAST = 1000; // key-stretching rounds; damage handling does not depend on them
const PASSWORD = "integrity-password";

function* numbers(label: string): Generator<number> {
  for (let n = 0; ; n++) {
    const b = createHash("sha256").update(`${label}|${n}`).digest();
    for (let i = 0; i < 32; i += 4) yield b.readUInt32LE(i);
  }
}
const rand = numbers("songseal-integrity");
const below = (n: number): number => rand.next().value! % n;
const cover = (n: number): Int16Array => Int16Array.from({ length: n }, () => below(20001) - 10000);

type Outcome = "exact" | "refused" | "WRONG TEXT" | "OTHER ERROR";
async function open(samples: Int16Array, want: string, password = PASSWORD): Promise<Outcome> {
  try {
    return (await extractMessage(samples, password, FAST)) === want ? "exact" : "WRONG TEXT";
  } catch (e) {
    return e instanceof StegoError ? "refused" : "OTHER ERROR";
  }
}
async function tally(runs: number, trial: () => Promise<Outcome>): Promise<Record<string, number>> {
  const out: Record<string, number> = { runs };
  for (let i = 0; i < runs; i++) {
    const r = await trial();
    out[r] = (out[r] ?? 0) + 1;
  }
  return out;
}

const ALPHABETS: Record<string, () => string> = {
  ascii: () => String.fromCharCode(32 + below(95)),
  "accents, Arabic, Chinese, emoji": () => ["é", "ß", "س", "م", "音", "楽", "🎵", "👩‍🚀", "e\u0301", "\u0000", "\n"][below(11)]!,
};
const results: Record<string, unknown> = {};
for (const [name, char] of Object.entries(ALPHABETS)) {
  results[`round trip, ${name}`] = await tally(500, async () => {
    const samples = cover(2000 + below(30000));
    const max = maxMessageBytes(samples.length);
    let text = char();
    const target = below(max);
    while (Buffer.byteLength(text) < target) text += char();
    while (Buffer.byteLength(text) > max) text = Array.from(text).slice(0, -1).join("");
    return open(await embedMessage(samples, text || "a", PASSWORD, FAST), text || "a");
  });
}
results["message at exactly the capacity limit"] = await tally(50, async () => {
  const samples = cover(2000 + below(20000));
  const text = "x".repeat(maxMessageBytes(samples.length));
  return open(await embedMessage(samples, text, PASSWORD, FAST), text);
});
results["message one byte over the limit"] = await tally(50, async () => {
  const samples = cover(2000 + below(20000));
  try {
    await embedMessage(samples, "x".repeat(maxMessageBytes(samples.length) + 1), PASSWORD, FAST);
    return "WRONG TEXT";
  } catch (e) {
    return e instanceof StegoError && e.code === "CAPACITY" ? "refused" : "OTHER ERROR";
  }
});
results["text with half of a surrogate pair"] = await tally(1, async () => {
  const text = "broken \uD83C text";
  return open(await embedMessage(cover(20000), text, PASSWORD, FAST), text);
});

const N = 44100;
const TEXT = "Integrity test message.";
const base = cover(N);
const entropy = { salt: new Uint8Array(16).fill(7), iv: new Uint8Array(12).fill(9) };
const sealed = await embedMessage(base, TEXT, PASSWORD, { iterations: FAST, entropy });
// Sealing an all-zero and an all-one cover the same way shows which samples carry the message.
const zeros = extractLsbStream(await embedMessage(new Int16Array(N), TEXT, PASSWORD, { iterations: FAST, entropy }));
const ones = extractLsbStream(await embedMessage(new Int16Array(N).fill(1), TEXT, PASSWORD, { iterations: FAST, entropy }));
const used = Array.from({ length: N }, (_, i) => i).filter((i) => zeros[i] === ones[i]);
const usedSet = new Set(used);
const edit = (change: (s: Int16Array) => void): Int16Array => { const s = sealed.slice(); change(s); return s; };

results["samples that carry the message"] = { used: used.length, of: N };
let k = 0;
results["flip the low bit of each used sample, one at a time"] = await tally(used.length, () => {
  const i = used[k++]!;
  return open(edit((s) => { s[i] = s[i]! ^ 1; }), TEXT);
});
results["flip the low bit of one unused sample"] = await tally(300, () => {
  let i = below(N);
  while (usedSet.has(i)) i = below(N);
  return open(edit((s) => { s[i] = s[i]! ^ 1; }), TEXT);
});
results["replace all bits except the low bit with other audio"] = await tally(20, () => {
  const other = cover(N);
  return open(edit((s) => { for (let i = 0; i < N; i++) s[i] = (other[i]! & ~1) | (s[i]! & 1); }), TEXT);
});
results["remove one sample from the start"] = await tally(1, () => open(sealed.slice(1), TEXT));
results["remove one sample from the end"] = await tally(1, () => open(sealed.slice(0, -1), TEXT));
results["add one silent sample at the end"] = await tally(1, () => {
  const longer = new Int16Array(N + 1);
  longer.set(sealed);
  return open(longer, TEXT);
});
k = 0;
results["wrong password"] = await tally(1000, () => open(sealed, TEXT, `wrong-${k++}`));
k = 0;
results["untouched audio"] = await tally(1000, () => open(cover(5000), "", `guess-${k++}`));

writeFileSync(process.argv[2]!, JSON.stringify(results, null, 1) + "\n");
