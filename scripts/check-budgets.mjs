/**
 * Runs the heaviest work the app does, each in a process of its own, and fails if it uses more memory or time than allowed.
 * Needs Linux, which reports the most memory a process has used.
 *
 *   npm run test:budgets
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

/**
 * Memory budgets are a quarter or more above what was measured on 24 December 2026, because it hardly varies.
 * Time budgets are about five times what was measured, because CI machines do vary. They catch work that grew out of
 * proportion, not small slowdowns.
 */
const BUDGETS = {
  "seal a 5-minute song": { mb: 200, seconds: 5 },
  "seal the longest song allowed": { mb: 1150, seconds: 10 },
  "open a 5-minute song": { mb: 20, seconds: 2 },
  "open a 5-minute song with the wrong password": { mb: 20, seconds: 4 },
  "open the longest song allowed": { mb: 20, seconds: 3 },
  "refuse a v4 song that claims to be full of message": { mb: 45, seconds: 180 },
  "refuse a v2 song that claims to be full of message": { mb: 45, seconds: 50 },
  "refuse a v1 song that claims to be full of message, with any password": { mb: 45, seconds: 180 },
  "refuse a WAV that claims more sound than it holds": { mb: 10, seconds: 1 },
  "refuse a WAV longer than the limit": { mb: 15, seconds: 1 },
  "seal and open the largest vault allowed": { mb: 160, seconds: 6 },
  "refuse a vault that asks for a slow password step": { mb: 10, seconds: 1 },
};

const folder = mkdtempSync(join(tmpdir(), "songseal-budgets-"));
try {
  const bundle = join(folder, "cases.mjs");
  await build({
    entryPoints: [fileURLToPath(new URL("budget-cases.ts", import.meta.url))],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: bundle,
    logLevel: "error",
  });
  const measure = (name) => {
    const run = `import { runCase } from ${JSON.stringify(pathToFileURL(bundle).href)}; console.log(JSON.stringify(await runCase(${JSON.stringify(name)})));`;
    // Linux hands out large blocks untouched, and they cost nothing until used. After one is freed, though, the C library may
    // keep it and clear it by hand for the next request, which counts all of it. That depended on when garbage was collected,
    // and added 18 MB to some runs. Setting this limit, even to its usual starting value, stops the library from raising it.
    const env = { ...process.env, MALLOC_MMAP_THRESHOLD_: "131072" };
    const child = spawnSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", run], { encoding: "utf8", maxBuffer: 1 << 24, env });
    if (child.status !== 0) throw new Error(`${name} failed:\n${child.stderr}`);
    return JSON.parse(child.stdout.trim().split("\n").at(-1));
  };
  let over = 0;
  for (const [name, budget] of Object.entries(BUDGETS)) {
    const { mb, seconds } = measure(name);
    const bad = mb > budget.mb || seconds > budget.seconds;
    if (bad) over += 1;
    console.log(`${bad ? "OVER" : "ok  "}  ${name}: ${Math.round(mb)} of ${budget.mb} MB, ${seconds.toFixed(1)} of ${budget.seconds} s`);
  }
  if (over > 0) {
    console.error(`${over} over budget. If the extra use is intended, raise the budget in scripts/check-budgets.mjs and say why.`);
    process.exitCode = 1;
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
