import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
// @ts-expect-error a plain script without types
import { compareWithList, EXPECTED, NOT_CHECKS, overall, summarizeWorkflows, toMarkdown, WORKFLOWS } from "../scripts/release-evidence.mjs";

type Job = { name: string; conclusion: string | null; run_attempt?: number };
type Run = { id: number; status?: string; conclusion?: string; jobs: Job[] };
const job = ({ name, conclusion, run_attempt = 1 }: Job) => ({
  name, conclusion, run_attempt, status: conclusion ? "completed" : "in_progress", html_url: `job/${name}`,
});
const allGood = (name: string): Job[] => EXPECTED[name].map((expected: string) => ({ name: expected, conclusion: "success" }));
const MAIN = "Release desktop";

/** Every workflow passed, except that Release desktop has these runs. */
function withRuns(runs: Run[], ownRun = 0) {
  const all = [
    ...WORKFLOWS.filter((name: string) => name !== MAIN).map((name: string, index: number) => ({ name, id: index + 1, jobs: allGood(name) })),
    ...runs.map((run) => ({ name: MAIN, ...run })),
  ] as (Run & { name: string })[];
  return summarizeWorkflows(
    all.map((run) => ({ status: "completed", conclusion: "success", html_url: `run/${run.id}`, ...run })),
    (id: number) => all.find((run) => run.id === id)!.jobs.map(job),
    ownRun,
  );
}
/** One run where everything passed, plus these jobs. */
const workflows = (extra: Job[], run: Partial<Run> = {}, ownRun = 0) =>
  withRuns([{ id: 10, jobs: [...allGood(MAIN), ...extra], ...run }], ownRun);
const text = (summary: unknown) => toMarkdown({
  commit: "c", recordedAtUtc: "now", automatedChecks: "x", notCovered: [], workflows: summary, installers, source: {}, sbomComponents: 3,
});
const sha = "a".repeat(64);
const file = { name: "Songseal.exe", bytes: 1, sha256: sha, provenance: "verified" };
const installers = compareWithList([file], `${sha}  Songseal.exe\n`);

describe("the release evidence record", () => {
  it("passes only when everything passed", () => {
    expect(overall(workflows([]), installers)).toBe("passed");
    expect(overall(workflows([]), null)).toBe("incomplete");
  });

  it.each([
    ["failure", "failed"], ["cancelled", "failed"], ["timed_out", "failed"], ["skipped", "incomplete"], [null, "incomplete"],
  ])("does not call a job that ended as %s passed", (conclusion, expected) => {
    expect(overall(workflows([{ name: "other", conclusion }]), installers)).toBe(expected);
  });

  it("notices a missing workflow, a missing job and a run that has not finished, except its own", () => {
    expect(overall(summarizeWorkflows([], () => []), installers)).toBe("incomplete");
    expect(overall(workflows([], { jobs: [] }), installers)).toBe("incomplete");
    const partly = workflows([], { jobs: allGood(MAIN).slice(1) });
    expect(overall(partly, installers)).toBe("incomplete");
    expect(text(partly)).toContain("| gate | never appeared |");
    const running = { status: "in_progress", conclusion: undefined };
    expect(overall(workflows([], running), installers)).toBe("incomplete");
    expect(overall(workflows([], running, 10), installers)).toBe("passed");
  });

  it("does not pass a finished run that GitHub calls failed", () => {
    expect(overall(workflows([], { conclusion: "failure" }), installers)).toBe("failed");
  });

  it("keeps an earlier failure in the record after a new attempt passes", () => {
    const summary = workflows([], {
      jobs: [{ name: "gate", conclusion: "failure" }, ...allGood(MAIN).map((item) => ({ ...item, run_attempt: 2 }))],
    });
    expect(overall(summary, installers)).toBe("passed");
    expect(text(summary)).toContain("attempt 1: failure");
    expect(text(summary)).toContain("not an approval to publish");
  });

  describe("with several runs of one commit", () => {
    const passed = { jobs: allGood(MAIN) };
    const failed = { conclusion: "failure", jobs: [...allGood(MAIN).slice(1), { name: "gate", conclusion: "failure" }] };
    const running = { status: "in_progress", conclusion: undefined, jobs: allGood(MAIN) };

    it("judges the run that made the files, not a newer one", () => {
      const summary = withRuns([{ id: 10, ...failed }, { id: 11, ...passed }], 10);
      expect(overall(summary, installers)).toBe("failed");
    });

    it("shows an older run that failed", () => {
      const summary = withRuns([{ id: 10, ...failed }, { id: 11, ...passed }]);
      expect(overall(summary, installers)).toBe("passed");
      expect(text(summary)).toContain("[run 10](run/10): failed. gate, attempt 1: failure");
    });

    it("does not pass while another run is unfinished", () => {
      const summary = withRuns([{ id: 10, ...running }, { id: 11, ...passed }], 11);
      expect(overall(summary, installers)).toBe("incomplete");
      expect(text(summary)).toContain("still running");
    });
  });

  it("expects exactly the jobs in the workflow files", () => {
    const names = ["ci", "qualification", "build-mobile", "release-desktop"].map((file) => {
      const workflow = parse(readFileSync(`.github/workflows/${file}.yml`, "utf8"));
      const jobs = Object.entries<{ name?: string; strategy?: { matrix: { os?: string[]; include?: Record<string, string>[] } } }>(workflow.jobs);
      const expanded = jobs.flatMap(([key, { name, strategy }]) => {
        if (!strategy) return [name ?? key];
        const rows = strategy.matrix.include ?? strategy.matrix.os!.map((os) => ({ os }));
        return rows.map((row) => name?.replace("${{ matrix.os }}", row.os!) ?? `${key} (${Object.values(row).join(", ")})`);
      });
      return [workflow.name, expanded.filter((name) => file !== "release-desktop" || !NOT_CHECKS.includes(name)).sort()];
    });
    const expected = Object.entries<string[]>(EXPECTED).map(([name, jobs]) => [name, [...jobs].sort()]);
    expect(names).toEqual(expected);
  });

  it.each([
    ["changed", [{ ...file, sha256: "b".repeat(64) }]],
    ["missing", []],
    ["not in the list", [file, { ...file, name: "extra.exe" }]],
    ["refused by the provenance check", [{ ...file, provenance: "failed" }]],
  ])("fails when a file is %s", (_what, files) => {
    expect(overall(workflows([]), compareWithList(files, `${sha}  Songseal.exe\n`))).toBe("failed");
  });

  it("does not pass files without provenance, and rejects a damaged list", () => {
    const none = compareWithList([{ ...file, provenance: "none" }], `${sha}  Songseal.exe\n`);
    expect(overall(workflows([]), none)).toBe("incomplete");
    expect(() => compareWithList([file], "nonsense")).toThrow("cannot be read");
  });
});
