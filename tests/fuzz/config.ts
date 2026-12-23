import * as fc from "fast-check";

/**
 * Every run uses the same inputs unless FUZZ_SEED says otherwise, so a failure in CI is the same failure here.
 * A failure prints its seed and the smallest input found. FUZZ_RUNS multiplies the number of inputs, which
 * is otherwise three times what each test asks for.
 */
const seed = Number(process.env.FUZZ_SEED ?? 20261223);
const scale = Number(process.env.FUZZ_RUNS ?? 3);

export function runs(count: number): fc.Parameters<unknown> {
  return { seed, numRuns: Math.ceil(count * scale) };
}

/** Pass as the test's timeout. */
export const FUZZ_TIMEOUT = 60_000 * Math.max(1, scale);
