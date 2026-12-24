import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
// @ts-expect-error a plain script without types
import * as evidence from "../scripts/release-evidence.mjs";
// @ts-expect-error a plain script without types
import project, { LEFT_OUT } from "../assurance/evidence.mjs";
// @ts-expect-error a plain script without types
import budgetLimits from "../assurance/budgets.mjs";

const { checkProject, compareWithList, overall, readLog, toMarkdown } = evidence;
const { expected: EXPECTED, notChecks: NOT_CHECKS } = project;
const WORKFLOWS = Object.keys(EXPECTED);
const summarizeWorkflows = (...rest: unknown[]) => evidence.summarizeWorkflows(project, ...rest);
const addDetails = (...rest: unknown[]) => evidence.addDetails(project, ...rest);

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
    const budgets = Object.keys(budgetLimits).length;
    const tests = "      Tests  399 passed | 2 skipped (401)";
    const observed = '  "passed": true,';
    const logs: Record<string, string[]> = {
      test: ["Image: ubuntu-24.04", "Version: 20261129.29.1", "node: v24.21.0", tests,
        " \u001b[32m✓\u001b[39m tests/format-fixtures.test.ts (7 tests | 1 skipped) 1700ms",
        ...Array.from({ length: budgets }, (_, index) => `ok    case ${index}: 55 of 70 MB, 0.2 of 2 s`)],
      gate: [tests],
      android: [tests, observed],
      ios: [tests, observed, observed],
      "offline-linux": [observed, '  "passed": false,', observed, observed],
      desktop: [observed],
      "dependency-audit": ["all", "production"].map((name) => `qa-evidence/audit-${name}.json: zero reported dependency vulnerabilities`),
      mutation: ["138 of 174 changes noticed by the tests in 202s.", "36 known to be harmless."],
      build: ["  • packaging       platform=win32 arch=x64 electron=45.8.2 appOutDir=release",
        "  • no code signing certificate configured, signing is skipped  path=release"],
      installed: Array.from({ length: 20 }, (_, index) => `pass  check ${index}  (0.3 s)`),
      songs: ["pass  open a song sealed on a  (0.3 s)", "pass  open a song sealed on b  (0.3 s)"],
    };
    const linesOf = (name: string) => logs[name] ?? logs[name.split(" ")[0]] ?? [];
    const logOf = ({ name }: { name: string }) => linesOf(name).map((line) => at + line).join("\r\n");
    /** The record when one job's log is this instead. */
    const withLog = (job: string, lines: string[]) =>
      addDetails(workflows([]), ({ name }: { name: string }) => (name === job ? lines.join("\n") : logOf({ name })));

    it("records the counts, budgets, tools and missing signature", () => {
      const summary = addDetails(workflows([]), logOf);
      expect(overall(summary, installers)).toBe("passed");
      const record = text(summary);
      for (const line of [
        "CI, test: 399 passed | 2 skipped (401)", "Skipped: tests/format-fixtures.test.ts (7 tests | 1 skipped)\n",
        "CI, test: case 8: 55 of 70 MB, 0.2 of 2 s", "mutation (1): 138 of 174 changes noticed by the tests, 36 accepted",
        "dependency-audit: audit-all.json: zero", "songseal-windows): not signed", "offline-linux: 3 passed",
        "installed app (macos-15-intel): 20 passed", "CI, test: ubuntu-24.04 20261129.29.1, Node 24.21.0",
      ]) expect(record).toContain(line);
      expect(readLog(logOf({ name: "build" })).electron).toEqual(["45.8.2"]);
    });

    it.each([
      "test", "gate", "dependency-audit", "mutation (2)", "android", "ios", "offline-linux",
      "desktop (macos-latest, desktop:dist:mac)", "installed app (windows-latest)", "songs from other systems (ubuntu-latest)",
    ])("does not pass when %s says nothing, or leaves something out", (name) => {
      expect(overall(withLog(name, []), installers)).toBe("incomplete");
      expect(text(withLog(name, []))).toContain(`missing from the log: ${name}: `);
      expect(overall(withLog(name, linesOf(name).slice(0, -1)), installers)).toBe("incomplete");
    });

    it.each([
      ["test", "      Tests  3 failed | 396 passed (399)", "failed"],
      ["test", "OVER  case 9: 99 of 70 MB, 0.2 of 2 s", "failed"],
      ["mutation (1)", "5 not noticed. Add a test for each, or say why it is harmless.", "failed"],
      ["dependency-audit", "qa-evidence/audit-all.json: 4 high", "failed"],
    ])("fails when the log of %s says: %s", (name, line, expected) => {
      expect(overall(withLog(name, [...linesOf(name), line]), installers)).toBe(expected);
    });

    it("keeps no control characters", () => {
      expect(readLog("pass  a\u001b]0;title\u0007 b\u007f  (0.1 s)").appChecks).toEqual(["a]0;title b  (0.1 s)"]);
    });

    it("notices mutations that do not add up, and a log that cannot be fetched", () => {
      expect(overall(withLog("mutation (1)", ["0 of 175 changes noticed by the tests in 2s.", "36 known to be harmless."]), installers)).toBe("incomplete");
      const unread = addDetails(workflows([]), () => { throw new Error("HTTP 500"); });
      expect(overall(unread, installers)).toBe("incomplete");
      expect(text(unread)).toContain("gate: the log could not be read");
    });

  });

  it("accepts Songseal's project file, and refuses one with a gap", () => {
    expect(checkProject(project)).toBe(project);
    for (const part of Object.keys(project)) expect(() => checkProject({ ...project, [part]: undefined }), part).toThrow(`no ${part}`);
    expect(() => checkProject({ ...project, required: { CI: { tset: { tests: 1 } } } })).toThrow("Not an expected job: CI, tset");
    expect(() => checkProject({ ...project, expected: { ...EXPECTED, CI: [] } })).toThrow("must expect a job");
    expect(() => checkProject({ ...project, notCovered: [] })).toThrow("does not cover");
    expect(() => checkProject({ ...project, releaseWorkflow: { name: "Release", file: "x.yml" } })).toThrow("Not an expected workflow");
  });

  it("expects exactly the jobs in the workflow files", () => {
    const names = readdirSync(".github/workflows").flatMap((file) => {
      const workflow = parse(readFileSync(`.github/workflows/${file}`, "utf8"));
      if (workflow.name in LEFT_OUT) return [];
      const jobs = Object.entries<{ name?: string; strategy?: { matrix: { os?: string[]; part?: number[]; include?: Record<string, string>[] } } }>(workflow.jobs);
      const expanded = jobs.flatMap(([key, { name, strategy }]) => {
        if (!strategy) return [name ?? key];
        const { include, os, part } = strategy.matrix;
        const rows: Record<string, string>[] = include ?? os?.map((value) => ({ os: value })) ?? part!.map((value) => ({ part: `${value}` }));
        return rows.map((row) => name?.replace("${{ matrix.os }}", row.os!) ?? `${key} (${Object.values(row).join(", ")})`);
      });
      return [[workflow.name, expanded.filter((name) => workflow.name !== MAIN || !NOT_CHECKS.includes(name)).sort()]];
    });
    const expected = Object.entries<string[]>(EXPECTED).map(([name, jobs]) => [name, [...jobs].sort()]);
    expect(Object.fromEntries(names)).toEqual(Object.fromEntries(expected));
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
