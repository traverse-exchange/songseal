import type { Plugin } from "vite";
import { defineConfig, mergeConfig } from "vitest/config";
// @ts-expect-error a plain script without types
import { mutantPlugin } from "./scripts/vitest-mutant.mjs";
import base from "./vite.config.ts";

/** Used by scripts/mutation-test.mjs. */
export default mergeConfig(
  base,
  defineConfig({
    // A cached copy of the unchanged file would make every change look unnoticed.
    test: { fsModuleCache: false },
    plugins: [mutantPlugin() as Plugin],
  }),
);
