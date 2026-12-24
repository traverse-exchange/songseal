import { resolve } from "node:path";

/** A vitest plugin for mutation-test.mjs. Changes one file as it is loaded, so the file on disk is never touched. */
export function mutantPlugin() {
  const mutant = JSON.parse(process.env.MUTANT || "null");
  return {
    name: "mutant",
    enforce: "pre",
    transform(code, id) {
      if (!mutant || id.split("?")[0] !== resolve(mutant.file)) return null;
      console.log("MUTANT_APPLIED");
      return { code: code.slice(0, mutant.start) + mutant.replacement + code.slice(mutant.end), map: null };
    },
  };
}
