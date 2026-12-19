import * as esbuild from "esbuild";
import { mkdir } from "node:fs/promises";

await mkdir("dist-electron", { recursive: true });

await esbuild.build({
  entryPoints: ["electron/main.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: "dist-electron/main.js",
  external: ["electron"],
  target: "node20",
  sourcemap: true,
});

await esbuild.build({
  entryPoints: ["electron/preload.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: "dist-electron/preload.js",
  external: ["electron"],
  target: "node20",
  sourcemap: true,
});

console.log("Electron main + preload built → dist-electron/");