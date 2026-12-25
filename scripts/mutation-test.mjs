/**
 * Breaks one security check at a time and runs the tests that should notice.
 * A change that no test notices is a survivor, and fails the run unless tests/mutation-survivors.json says why it is harmless.
 *
 *   npm run test:mutation                 every file
 *   npm run test:mutation -- wav stego    files whose path contains one of these words
 *   npm run test:mutation -- --shard=1/3  a third of the changes, for running parts side by side
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { parseSync } from "vite";

/** Quick tests come first, because they notice most changes and the rest then need not run. */
const VAULT_TESTS = ["vault-security-checks", "fuzz/vault", "vault-restore-loss", "vault-operation-ordering"];
const FORMAT_TESTS = ["tests/security-checks", "fuzz/stego", "extract-message-capacity", "spec-vectors"];
const STORAGE_TESTS = ["messenger-storage-audit", "messenger-storage-faults", "vault-security-checks", "vault-restore-loss", "model/storage-conformance", "tests/messenger.test"];
const TARGETS = {
  "src/lib/wav.ts": ["tests/security-checks", "fuzz/wav", "audio-limits"],
  "src/lib/audio-limits.ts": ["audio-limits", "audio-length", "fuzz/import-header", "tests/security-checks"],
  "src/lib/audio-decode.ts": ["audio-limits", "audio-length", "fuzz/audio-decode", "fuzz/wav", "tests/security-checks"],
  "src/lib/audio-length.ts": ["audio-length", "audio-limits", "fuzz/import-header"],
  "src/lib/crypto.ts": FORMAT_TESTS,
  "src/lib/stego.ts": FORMAT_TESTS,
  "src/lib/prng.ts": ["fuzz/scatter", ...FORMAT_TESTS],
  "src/lib/index-bitmap.ts": ["fuzz/scatter"],
  "src/lib/songseal-pipeline.ts": ["tests/security-checks", "encode-fail-closed"],
  "src/lib/worker-client.ts": ["fuzz/worker-client", "worker-cancel", "audio-limits", "tests/security-checks"],
  "src/lib/vault-kdf.ts": VAULT_TESTS,
  "src/lib/vault-payload.ts": VAULT_TESTS,
  "src/lib/vault.ts": VAULT_TESTS,
  "src/lib/vault-persist.ts": VAULT_TESTS,
  "src/lib/vault-lifecycle.ts": VAULT_TESTS,
  "src/lib/vault-session.ts": VAULT_TESTS,
  "src/lib/vault-unlock-flow.ts": VAULT_TESTS,
  "src/lib/messenger/limits.ts": ["tests/security-checks", "fuzz/vault", "messenger.test", "messenger-storage-faults"],
  "src/lib/idb.ts": STORAGE_TESTS,
  "src/lib/messenger/blob-store.ts": STORAGE_TESTS,
  "src/lib/messenger/reconcile.ts": STORAGE_TESTS,
  "src/lib/messenger/set-aside.ts": STORAGE_TESTS,
  "src/lib/messenger/normalize.ts": ["vault-security-checks", "fuzz/vault", "messenger-storage-faults"],
};
/** Only tests use these: writers for old formats, builders for the published test vectors, and helpers. */
const TEST_ONLY = /^(embedMessageV[123]|build\w+WirePayload|payloadPositionsV[23]|embedMessage\w+Legacy|bufferContainsAscii|\w+LooksEncrypted|\w+ForTests|__test_\w+)$/;
const SWAPS = { "<": "<=", "<=": "<", ">": ">=", ">=": ">", "===": "!==", "!==": "===", "&&": "||", "||": "&&" };
const ACCEPTED = new URL("../tests/mutation-survivors.json", import.meta.url);
const TIME_LIMIT_MS = 90_000;

/** Every place in a file where one check can be weakened. */
function mutantsOf(file) {
  const source = readFileSync(file, "utf8");
  const found = [];
  const add = (scope, start, end, replacement, note) =>
    found.push({ file, start, end, replacement, line: source.slice(0, start).split("\n").length, id: `${scope}: ${note}` });
  const text = (node) => source.slice(node.start, node.end).replace(/\s+/g, " ");
  const leaves = (node) => /\b(throw|return|continue|break)\b/.test(source.slice(node.start, node.end));

  const visit = (node, scope) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((each) => visit(each, scope));
    if (/^(TS(Type|Interface)|ImportDeclaration)/.test(node.type ?? "")) return;
    if (node.type === "FunctionDeclaration" || node.type === "MethodDefinition") scope = (node.id ?? node.key)?.name ?? scope;
    if (TEST_ONLY.test(scope)) return;
    if (node.type === "VariableDeclarator" && /Function/.test(node.init?.type ?? "")) scope = node.id.name ?? scope;

    // Loop ends are left alone: one step too far reads nothing, and one too few breaks every test.
    if (node.type === "ForStatement") return visit(node.body, scope);

    // Delays and failures that only tests turn on.
    if (node.type === "IfStatement" && /DelayMs|BlobFailure/.test(text(node.test))) return visit(node.consequent, scope);

    if (node.type === "IfStatement" && leaves(node.consequent)) {
      add(scope, node.test.start, node.test.end, "false", `never (${text(node.test)})`);
    }
    if ((node.type === "BinaryExpression" || node.type === "LogicalExpression") && SWAPS[node.operator]) {
      const between = source.indexOf(node.operator, node.left.end);
      add(scope, between, between + node.operator.length, SWAPS[node.operator], `${text(node)} with ${SWAPS[node.operator]}`);
    }
    if (node.type === "ExpressionStatement" && /^(await )?(assert|validate|throwIf|checkSize|mayApply|gate\.throwIf)\w*\(/.test(text(node))) {
      add(scope, node.start, node.end, ";", `without ${text(node)}`);
    }
    // Limits and costs, which are named in capitals.
    if (node.type === "VariableDeclarator" && /^[A-Z][A-Z0-9_]+$/.test(node.id.name ?? "") && /^[\d_*\s]+$/.test(text(node.init ?? { start: 0, end: 0 }))) {
      add("constants", node.init.end, node.init.end, " + 1", `${node.id.name} + 1`);
    }
    for (const [key, child] of Object.entries(node)) if (key !== "parent") visit(child, scope);
  };
  const { program, errors } = parseSync(file, source);
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`);
  visit(program, "top level");
  // The same change can be possible twice in one function.
  const seen = new Map();
  for (const mutant of found) {
    const count = (seen.get(mutant.id) ?? 0) + 1;
    seen.set(mutant.id, count);
    mutant.id = `${file} ${mutant.id}${count > 1 ? ` (${count})` : ""}`;
  }
  return found;
}

/** Resolves to true if the tests notice the change. Without a mutant, they must pass. */
function testsFail(tests, mutant) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--config", "vitest.mutation.config.ts", "--bail", "1", "--maxWorkers", mutant ? "1" : "4", ...tests], {
      env: { ...process.env, SONGSEAL_MUTANT: mutant ? JSON.stringify(mutant) : "", FUZZ_RUNS: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (output += data));
    // A change that makes the app hang has been noticed too.
    const timer = setTimeout(() => child.kill("SIGKILL"), TIME_LIMIT_MS);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (mutant && !output.includes("SONGSEAL_MUTANT_APPLIED")) reject(new Error(`The change was never loaded by ${tests}: ${mutant.id}\n${output}`));
      else resolve({ failed: code !== 0, output });
    });
  });
}

const words = process.argv.slice(2).filter((word) => !word.startsWith("--"));
const [shard, shards] = (/^--shard=(\d+)\/(\d+)$/.exec(process.argv.slice(2).find((word) => word.startsWith("--")) ?? "--shard=1/1") ?? []).slice(1).map(Number);
if (!(shard >= 1 && shard <= shards)) throw new Error("Use --shard=1/3, --shard=2/3 and so on.");
const files = Object.keys(TARGETS).filter((file) => words.length === 0 || words.some((word) => file.includes(word)));
/** Reasons, each with the changes it covers. */
const accepted = new Set(Object.values(JSON.parse(readFileSync(ACCEPTED, "utf8"))).flat());
const everything = files.flatMap(mutantsOf);
const mutants = everything.filter((_, i) => i % shards === shard - 1);
if (mutants.length === 0) throw new Error("Nothing to change. Check the words given.");
const started = Date.now();

const needed = [...new Set(files.flatMap((file) => TARGETS[file]))];
const clean = await testsFail(needed, null);
if (clean.failed) {
  console.error(clean.output);
  throw new Error("These tests fail before anything is changed.");
}

const survivors = [];
const queue = [...mutants];
let done = 0;
await Promise.all(
  Array.from({ length: Math.max(1, Math.min(4, availableParallelism())) }, async () => {
    for (let mutant = queue.shift(); mutant; mutant = queue.shift()) {
      // The first tests listed are quick and notice most changes.
      const [first, ...others] = TARGETS[mutant.file];
      const noticed = (await testsFail([first], mutant)).failed || (others.length > 0 && (await testsFail(others, mutant)).failed);
      if (!noticed) {
        survivors.push(mutant);
        if (!accepted.has(mutant.id)) console.log(`NOT NOTICED  ${mutant.file}:${mutant.line}  ${mutant.id.slice(mutant.file.length + 1)}`);
      }
      if (++done % 50 === 0) console.log(`${done} of ${mutants.length}`);
    }
  }),
);

const surprises = survivors.filter((mutant) => !accepted.has(mutant.id));
const known = (id) => mutants.some((mutant) => mutant.id === id) || !everything.some((mutant) => mutant.id === id);
const unneeded = [...accepted].filter(
  (id) => files.some((file) => id.startsWith(`${file} `)) && known(id) && !survivors.some((mutant) => mutant.id === id),
);
console.log(`\n${mutants.length - survivors.length} of ${mutants.length} changes noticed by the tests in ${Math.round((Date.now() - started) / 1000)}s.`);
console.log(`${survivors.length - surprises.length} known to be harmless.`);
for (const id of unneeded) console.log(`No longer needed in tests/mutation-survivors.json: ${id}`);
if (surprises.length > 0) console.log(`${surprises.length} not noticed. Add a test for each, or say in tests/mutation-survivors.json why it is harmless.`);
process.exitCode = surprises.length > 0 ? 1 : 0;
