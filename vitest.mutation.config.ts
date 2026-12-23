import { resolve } from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vite.config.ts";

/** Used by scripts/mutation-test.mjs. Changes one file as it is loaded, so the file on disk is never touched. */
const mutant = JSON.parse(process.env.SONGSEAL_MUTANT || "null") as { file: string; start: number; end: number; replacement: string } | null;

export default mergeConfig(
  base,
  defineConfig({
    // A cached copy of the unchanged file would make every change look unnoticed.
    test: { fsModuleCache: false },
    plugins: [
      {
        name: "songseal-mutant",
        enforce: "pre",
        transform(code, id) {
          if (!mutant || id.split("?")[0] !== resolve(mutant.file)) return null;
          console.log("SONGSEAL_MUTANT_APPLIED");
          return { code: code.slice(0, mutant.start) + mutant.replacement + code.slice(mutant.end), map: null };
        },
      },
    ],
  }),
);
