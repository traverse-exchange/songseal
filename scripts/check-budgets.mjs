/**
 * Runs the heaviest work a project does, each case in a process of its own, and fails if it uses more memory or time than allowed.
 * Needs Linux, which reports the most memory a process has used.
 *
 *   node scripts/check-budgets.mjs scripts/budget-cases.ts assurance/budgets.mjs
 *
 * The first file exports runCase(name), which resolves to { mb, seconds }. The second has the limits for each name.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const [casesFile, budgetsFile] = process.argv.slice(2);
if (!casesFile || !budgetsFile) throw new Error("Give the file of cases and the file of budgets");
const { default: budgets } = await import(pathToFileURL(resolve(budgetsFile)).href);
if (Object.keys(budgets).length === 0) throw new Error("There are no budgets to check");
for (const [name, { mb, seconds }] of Object.entries(budgets)) {
  if (!(mb > 0 && seconds > 0)) throw new Error(`Give both mb and seconds: ${name}`);
}

const folder = mkdtempSync(join(tmpdir(), "budgets-"));
try {
  const bundle = join(folder, "cases.mjs");
  await build({
    entryPoints: [resolve(casesFile)],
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
  for (const [name, budget] of Object.entries(budgets)) {
    const { mb, seconds } = measure(name);
    const bad = mb > budget.mb || seconds > budget.seconds;
    if (bad) over += 1;
    console.log(`${bad ? "OVER" : "ok  "}  ${name}: ${Math.round(mb)} of ${budget.mb} MB, ${seconds.toFixed(1)} of ${budget.seconds} s`);
  }
  if (over > 0) {
    console.error(`${over} over budget. If the extra use is intended, raise the budget in ${budgetsFile} and say why.`);
    process.exitCode = 1;
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
