import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script without types
import { compareWithList, overall, summarizeWorkflows, toMarkdown, WORKFLOWS } from "../scripts/release-evidence.mjs";

type Job = { name: string; conclusion: string | null; run_attempt?: number };
const run = (name: string, id: number, status = "completed") => ({ name, id, status, html_url: `run/${id}` });
const job = ({ name, conclusion, run_attempt = 1 }: Job) => ({
  name, conclusion, run_attempt, status: conclusion ? "completed" : "in_progress", html_url: `job/${name}`,
});
/** Every workflow passed, except that the first one has these jobs. */
function workflows(jobs: Job[], status = "completed", ownRun = 0) {
  const runs = WORKFLOWS.map((name: string, index: number) => run(name, index + 1, index === 0 ? status : "completed"));
  return summarizeWorkflows(runs, (id: number) => (id === 1 ? jobs : [{ name: "test", conclusion: "success" }]).map(job), ownRun);
}
const good = { name: "test", conclusion: "success" };
const sha = "a".repeat(64);
const file = { name: "Songseal.exe", bytes: 1, sha256: sha, provenance: "verified" };
const installers = compareWithList([file], `${sha}  Songseal.exe\n`);

describe("the release evidence record", () => {
  it("passes only when everything passed", () => {
    expect(overall(workflows([good]), installers)).toBe("passed");
    expect(overall(workflows([good]), null)).toBe("incomplete");
  });

  it.each([
    ["failure", "failed"], ["cancelled", "failed"], ["timed_out", "failed"], ["skipped", "incomplete"], [null, "incomplete"],
  ])("does not call a job that ended as %s passed", (conclusion, expected) => {
    expect(overall(workflows([good, { name: "other", conclusion }]), installers)).toBe(expected);
  });

  it("notices a missing workflow and one that is still running, except its own", () => {
    expect(overall(summarizeWorkflows([], () => []), installers)).toBe("incomplete");
    expect(overall(workflows([good], "in_progress"), installers)).toBe("incomplete");
    expect(overall(workflows([good], "in_progress", 1), installers)).toBe("passed");
    expect(overall(workflows([]), installers)).toBe("incomplete");
  });

  it("keeps an earlier failure in the record after a new attempt passes", () => {
    const summary = workflows([{ ...good, conclusion: "failure" }, { ...good, run_attempt: 2 }]);
    expect(overall(summary, installers)).toBe("passed");
    const text = toMarkdown({
      commit: "c", recordedAtUtc: "now", automatedChecks: "passed", notCovered: [], workflows: summary, installers, source: {}, sbomComponents: 3,
    });
    expect(text).toContain("attempt 1: failure");
    expect(text).toContain("not an approval to publish");
  });

  it.each([
    ["changed", [{ ...file, sha256: "b".repeat(64) }]],
    ["missing", []],
    ["not in the list", [file, { ...file, name: "extra.exe" }]],
    ["refused by the provenance check", [{ ...file, provenance: "failed" }]],
  ])("fails when a file is %s", (_what, files) => {
    expect(overall(workflows([good]), compareWithList(files, `${sha}  Songseal.exe\n`))).toBe("failed");
  });

  it("does not pass files without provenance, and rejects a damaged list", () => {
    const none = compareWithList([{ ...file, provenance: "none" }], `${sha}  Songseal.exe\n`);
    expect(overall(workflows([good]), none)).toBe("incomplete");
    expect(() => compareWithList([file], "nonsense")).toThrow("cannot be read");
  });
});
