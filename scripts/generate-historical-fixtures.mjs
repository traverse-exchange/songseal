/**
 * Regenerate spec/fixtures/*.wav using encoders from historical git commits (git worktree).
 *
 *   node scripts/generate-historical-fixtures.mjs
 *
 * v1 → 7e2f7ab (initial Songseal), v2 → 7022a72 (pre-v3), v3 → 22c431e (main @ Phase-1),
 * v4 → current HEAD encoder.
 */
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE_DIR = path.join(REPO_ROOT, "spec", "fixtures");
const WORKTREE_PARENT = path.join(REPO_ROOT, ".fixture-worktrees");

const FIXTURE_INPUT = {
  sampleRate: 22_050,
  channels: 1,
  sampleCount: 8192,
  password: "fixture-password-cross-format",
  message: "Songseal cross-format fixture plaintext",
  saltHex: "fedcba9876543210fedcba9876543210",
  ivHex: "0102030405060708090a0b0c",
};

const COMMITS = {
  1: "7e2f7abd154efc1d712de568edab853b36d70acd",
  2: "7022a72c570b23d66859aaaa1ff166a9e677265b",
  3: "22c431e1bbe3440f1f073daa1a1f142c69e70a2d",
};

function sh(command, cwd = REPO_ROOT) {
  execSync(command, { cwd, stdio: "inherit", env: process.env });
}

function shOut(command, cwd = REPO_ROOT) {
  return execSync(command, { cwd, encoding: "utf8" }).trim();
}

function pcmHexFromRunner() {
  const samples = [];
  for (let i = 0; i < FIXTURE_INPUT.sampleCount; i++) {
    samples.push((i % 23) * 97 - 1100);
  }
  const buf = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(samples[i], i * 2);
  }
  return buf.toString("hex");
}

function writeRunnerScript(worktree, formatVersion) {
  const entropyBlock =
    formatVersion >= 2
      ? `
const entropy = {
  salt: hexToBytes(${JSON.stringify(FIXTURE_INPUT.saltHex)}),
  iv: hexToBytes(${JSON.stringify(FIXTURE_INPUT.ivHex)}),
};
`
      : "";

  const embedCall =
    formatVersion >= 2
      ? `await embedMessage(samples, message, password, { entropy })`
      : `await embedMessage(samples, message, password)`;

  const imports =
    formatVersion >= 2
      ? `import { embedMessage } from "./src/lib/stego.ts";
import { hexToBytes } from "./src/lib/spec-bytes.ts";`
      : `import { embedMessage } from "./src/lib/stego.ts";`;

  const script = `${imports}
import { writeFileSync } from "node:fs";
import { encodeWav } from "./src/lib/wav.ts";

const sampleRate = ${FIXTURE_INPUT.sampleRate};
const channels = ${FIXTURE_INPUT.channels};
const sampleCount = ${FIXTURE_INPUT.sampleCount};
const samples = new Int16Array(sampleCount);
for (let i = 0; i < sampleCount; i++) {
  samples[i] = (i % 23) * 97 - 1100;
}
const password = ${JSON.stringify(FIXTURE_INPUT.password)};
const message = ${JSON.stringify(FIXTURE_INPUT.message)};
${entropyBlock}
const encoded = ${embedCall};
const wav = encodeWav({ sampleRate, channels, samples: encoded });
writeFileSync(process.argv[2], Buffer.from(wav));
`;

  writeFileSync(path.join(worktree, ".fixture-encode.mjs"), script);
}

function encodeInWorktree(commitSha, formatVersion, outWav) {
  const short = commitSha.slice(0, 12);
  const worktree = path.join(WORKTREE_PARENT, `fmt-v${formatVersion}-${short}`);
  rmSync(worktree, { recursive: true, force: true });
  mkdirSync(WORKTREE_PARENT, { recursive: true });
  sh(`git worktree add -f ${worktree} ${commitSha}`);
  try {
    sh("npm ci", worktree);
    sh("npm install --no-save tsx", worktree);
    writeRunnerScript(worktree, formatVersion);
    sh(`npx tsx .fixture-encode.mjs ${outWav}`, worktree);
  } finally {
    sh(`git worktree remove -f ${worktree}`);
  }
}

function encodeV4AtHead(outWav) {
  writeRunnerScript(REPO_ROOT, 4);
  const runner = path.join(REPO_ROOT, ".fixture-encode.mjs");
  sh(`npx tsx ${runner} ${outWav}`);
  rmSync(runner, { force: true });
}

mkdirSync(FIXTURE_DIR, { recursive: true });
const headSha = shOut("git rev-parse HEAD");

for (const [version, sha] of Object.entries(COMMITS)) {
  const wavPath = path.join(FIXTURE_DIR, `v${version}-regression.wav`);
  console.log(`Encoding v${version} fixture at ${sha}…`);
  encodeInWorktree(sha, Number(version), wavPath);
}

const v4Path = path.join(FIXTURE_DIR, "v4-regression.wav");
console.log(`Encoding v4 fixture at HEAD ${headSha}…`);
encodeV4AtHead(v4Path);

const pcmHex = pcmHexFromRunner();
const manifest = {
  generatedAt: new Date().toISOString(),
  fixtures: [
    {
      formatVersion: 1,
      encoderCommitSha: COMMITS[1],
      password: FIXTURE_INPUT.password,
      message: FIXTURE_INPUT.message,
      sampleRate: FIXTURE_INPUT.sampleRate,
      channels: FIXTURE_INPUT.channels,
      pcmHex,
      wavFile: "v1-regression.wav",
    },
    {
      formatVersion: 2,
      encoderCommitSha: COMMITS[2],
      password: FIXTURE_INPUT.password,
      message: FIXTURE_INPUT.message,
      sampleRate: FIXTURE_INPUT.sampleRate,
      channels: FIXTURE_INPUT.channels,
      pcmHex,
      wavFile: "v2-regression.wav",
      entropy: { saltHex: FIXTURE_INPUT.saltHex, ivHex: FIXTURE_INPUT.ivHex },
    },
    {
      formatVersion: 3,
      encoderCommitSha: COMMITS[3],
      password: FIXTURE_INPUT.password,
      message: FIXTURE_INPUT.message,
      sampleRate: FIXTURE_INPUT.sampleRate,
      channels: FIXTURE_INPUT.channels,
      pcmHex,
      wavFile: "v3-regression.wav",
      entropy: { saltHex: FIXTURE_INPUT.saltHex, ivHex: FIXTURE_INPUT.ivHex },
    },
    {
      formatVersion: 4,
      encoderCommitSha: headSha,
      password: FIXTURE_INPUT.password,
      message: FIXTURE_INPUT.message,
      sampleRate: FIXTURE_INPUT.sampleRate,
      channels: FIXTURE_INPUT.channels,
      pcmHex,
      wavFile: "v4-regression.wav",
      entropy: { saltHex: FIXTURE_INPUT.saltHex, ivHex: FIXTURE_INPUT.ivHex },
    },
  ],
};

writeFileSync(path.join(FIXTURE_DIR, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log("Wrote spec/fixtures/{v1,v2,v3,v4}-regression.wav and manifest.json");