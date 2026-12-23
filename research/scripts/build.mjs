/** Bundle the TypeScript research scripts. Usage: node research/scripts/build.mjs OUTDIR */
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const here = fileURLToPath(new URL(".", import.meta.url));
const outdir = process.argv[2];
if (!outdir) throw new Error("Usage: node research/scripts/build.mjs OUTDIR");
const common = { bundle: true, format: "esm", outdir, outExtension: { ".js": ".mjs" }, logLevel: "warning" };
await build({
  ...common,
  platform: "node",
  target: "node24",
  external: ["playwright"],
  entryPoints: ["seal_corpus", "integrity", "conversions", "performance", "interop", "browser"].map((n) => `${here}${n}.ts`),
});
// Splitting keeps the Node-only helper in its own file, which the browser never loads.
await build({ ...common, platform: "browser", splitting: true, external: ["node:crypto"], entryPoints: [`${here}browser_page.ts`] });
