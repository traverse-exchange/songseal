/**
 * Seal fixed inputs and print the SHA-256 of each sealed WAV.
 * Usage: node interop.mjs OUTDIR [EXPECTED.json]
 * With EXPECTED.json, exits 1 unless every hash matches.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extractMessage } from "../../src/lib/stego";
import { parseWav } from "../../src/lib/wav";
import { CASES, sealCase } from "./interop_cases";

const [outdir, expected] = process.argv.slice(2) as [string, string | undefined];
mkdirSync(outdir, { recursive: true });
const hashes: Record<string, string> = {};
for (const c of CASES) {
  const wav = await sealCase(c);
  if ((await extractMessage(parseWav(wav).samples, c.password)) !== c.message) throw new Error(`${c.name} did not open`);
  writeFileSync(`${outdir}/${c.name}.wav`, wav);
  hashes[c.name] = createHash("sha256").update(wav).digest("hex");
}
console.log(JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version, hashes }, null, 1));
if (expected) {
  const want = JSON.parse(readFileSync(expected, "utf8")) as Record<string, string>;
  if (JSON.stringify(want) !== JSON.stringify(hashes)) {
    console.error("Sealed files differ from the expected hashes.");
    process.exit(1);
  }
  console.log("All sealed files match the expected hashes.");
}
