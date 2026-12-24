import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
// @ts-expect-error a plain script without types
import { addDetails, compareWithList, EXPECTED, NOT_CHECKS, overall, readLog, summarizeWorkflows, toMarkdown, WORKFLOWS } from "../scripts/release-evidence.mjs";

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

  describe("reading the logs", () => {
    const at = "2026-12-23T06:35:00.1234567Z ";
    const logs: Record<string, string[]> = {
      test: ["Image: ubuntu-24.04", "Version: 20261129.29.1", "node: v24.21.0",
        " \u001b[32m✓\u001b[39m tests/format-fixtures.test.ts (7 tests | 1 skipped) 1700ms",
        "      Tests  399 passed | 2 skipped (401)", "ok    open a song: 55 of 70 MB, 0.2 of 2 s"],
      "dependency-audit": ["qa-evidence/audit-all.json: zero reported dependency vulnerabilities"],
      mutation: ["138 of 174 changes noticed by the tests in 202s.", "36 known to be harmless."],
      build: ["  • packaging       platform=win32 arch=x64 electron=45.8.2 appOutDir=release",
        "  • no code signing certificate configured, signing is skipped  path=release"],
    };
    const logOf = ({ name }: { name: string }) => (logs[name] ?? logs[name.split(" ")[0]] ?? []).map((line) => at + line).join("\r\n");

    it("records the counts, budgets, tools and missing signature", () => {
      const summary = addDetails(workflows([]), logOf);
      expect(overall(summary, installers)).toBe("passed");
      const record = text(summary);
      for (const line of [
        "CI, test: 399 passed | 2 skipped (401)", "Skipped: tests/format-fixtures.test.ts (7 tests | 1 skipped)\n",
        "CI, test: open a song: 55 of 70 MB, 0.2 of 2 s", "mutation (1): 138 of 174 changes noticed by the tests, 36 accepted",
        "dependency-audit: audit-all.json: zero", "songseal-windows): not signed",
        "CI, test: ubuntu-24.04 20261129.29.1, Node 24.21.0",
      ]) expect(record).toContain(line);
      expect(readLog(logOf({ name: "build" })).electron).toEqual(["45.8.2"]);
    });

    it("does not pass a job whose log lacks its result", () => {
      const summary = addDetails(workflows([]), (job: { name: string }) => (job.name === "mutation (2)" ? "" : logOf(job)));
      expect(overall(summary, installers)).toBe("incomplete");
      expect(text(summary)).toContain("nothing in the log about mutation (2): mutation");
    });
  });

  it("expects exactly the jobs in the workflow files", () => {
    const names = ["ci", "qualification", "mutation", "build-mobile", "release-desktop"].map((file) => {
      const workflow = parse(readFileSync(`.github/workflows/${file}.yml`, "utf8"));
      const jobs = Object.entries<{ name?: string; strategy?: { matrix: { os?: string[]; part?: number[]; include?: Record<string, string>[] } } }>(workflow.jobs);
      const expanded = jobs.flatMap(([key, { name, strategy }]) => {
        if (!strategy) return [name ?? key];
        const { include, os, part } = strategy.matrix;
        const rows: Record<string, string>[] = include ?? os?.map((value) => ({ os: value })) ?? part!.map((value) => ({ part: `${value}` }));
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
