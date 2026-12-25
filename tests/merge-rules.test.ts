import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
// @ts-expect-error A plain script without types.
import { asksSomeone, differences, ENVIRONMENT, RULESETS, SENSITIVE, sensitiveFiles } from "../scripts/merge-rules.mjs";
// @ts-expect-error A plain script without types.
import { EXPECTED } from "../scripts/release-evidence.mjs";

const workflows = readdirSync(".github/workflows").map((name) => parse(readFileSync(`.github/workflows/${name}`, "utf8")));
const byName = (name: string) => workflows.find((workflow) => workflow.name === name);
const review = byName("Sensitive change review");
const [main, releaseTags, retiredTags] = RULESETS;
const copy = () => structuredClone(RULESETS);

describe("the rules for merging into main", () => {
  it("require every check that runs on pull requests, and no other", () => {
    const required = main.rules.find((rule: { type: string }) => rule.type === "required_status_checks").parameters.required_status_checks;
    const { "Release desktop": _afterMerging, ...onPullRequests } = EXPECTED;
    expect(required.map((check: { context: string }) => check.context).sort())
      .toEqual([...Object.values<string[]>(onPullRequests).flat(), "sensitive-review"].sort());
    // 15368 is GitHub Actions. Without it, anything that can post a status could pass the check.
    expect(required.every((check: { integration_id: number }) => check.integration_id === 15368)).toBe(true);
    // A required check that never starts blocks the merge for good.
    for (const name of Object.keys(onPullRequests)) {
      const { on } = byName(name);
      expect(on, name).toHaveProperty("pull_request");
      expect(Object.keys(on.pull_request ?? {}).filter((key) => key !== "branches"), name).toEqual([]);
      expect(on.pull_request?.branches ?? ["main"], name).toEqual(["main"]);
    }
  });

  it("let nobody bypass them", () => {
    expect(RULESETS.map(({ name }: { name: string }) => `${name}.json`).sort()).toEqual(readdirSync(".github/rulesets").sort());
    for (const ruleset of RULESETS) expect(ruleset).toMatchObject({ enforcement: "active", bypass_actors: [] });
  });

  it("keep release tags as they are, and refuse the tags that old commits publish from", () => {
    const types = (ruleset: typeof main) => ruleset.rules.map((rule: { type: string }) => rule.type).sort();
    expect(releaseTags.conditions.ref_name).toEqual({ include: ["refs/tags/release-*"], exclude: [] });
    expect(types(releaseTags)).toEqual(["deletion", "non_fast_forward", "update"]);
    // In these patterns * stops at a slash, but the old workflows accept any tag that starts with v.
    expect(retiredTags.conditions.ref_name).toEqual({ include: ["refs/tags/v*", "refs/tags/v*/**/*"], exclude: [] });
    expect(types(retiredTags)).toEqual(["creation", "deletion", "non_fast_forward", "update"]);
  });

  it("notice settings that were weakened on GitHub", () => {
    expect(differences(copy())).toEqual([]);
    expect(differences([])).toHaveLength(3);
    const changed = (change: (ruleset: typeof main) => void) => {
      const live = copy();
      change(live[0]);
      return differences(live);
    };
    expect(changed((live) => { live.enforcement = "disabled"; })).toHaveLength(1);
    expect(changed((live) => { live.bypass_actors = [{ actor_id: 5 }]; })).toHaveLength(1);
    expect(changed((live) => { live.conditions.ref_name.exclude = ["refs/heads/main"]; })).toHaveLength(1);
    expect(changed((live) => { live.rules.pop(); })).toHaveLength(1);
    expect(changed((live) => { live.rules[3].parameters.required_status_checks.pop(); })).toHaveLength(1);
    // GitHub adds fields, and hides the bypass list from most readers.
    expect(changed((live) => { live.id = 1; live.rules[2].parameters.required_reviewers = []; delete live.bypass_actors; })).toEqual([]);
  });
});

describe("the review of sensitive changes", () => {
  it("covers files that exist", () => {
    const files = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n");
    for (const start of SENSITIVE) expect(files.some((file) => file.startsWith(start)), start).toBe(true);
  });

  it("finds sensitive files, also when they are moved away", () => {
    expect(sensitiveFiles([{ filename: "README.md" }, { filename: "src/styles.css" }])).toEqual([]);
    expect(sensitiveFiles([{ filename: "src/lib/vault-kdf.ts" }, { filename: "README.md" }])).toEqual(["src/lib/vault-kdf.ts"]);
    expect(sensitiveFiles([{ filename: "src/other.ts", previous_filename: "src/lib/crypto.ts" }])).toEqual(["src/lib/crypto.ts"]);
    expect(sensitiveFiles(Array.from({ length: 3000 }, () => ({ filename: "README.md" })))).toHaveLength(1);
  });

  it("refuses an environment that asks nobody", () => {
    expect(asksSomeone({})).toBe(false);
    expect(asksSomeone({ protection_rules: [{ type: "branch_policy" }] })).toBe(false);
    expect(asksSomeone({ protection_rules: [{ type: "required_reviewers", reviewers: [] }] })).toBe(false);
    expect(asksSomeone({ protection_rules: [{ type: "required_reviewers", reviewers: [{ type: "User" }] }] })).toBe(true);
  });

  it("runs main's own copy, never the pull request's code", () => {
    expect(review.on).toEqual({ pull_request_target: { branches: ["main"] } });
    expect(review.jobs.approval.environment).toBe(ENVIRONMENT);
    const steps = Object.values<{ steps: { uses?: string; with?: object }[] }>(review.jobs).flatMap((job) => job.steps);
    expect(steps.filter((step) => step.uses).map((step) => step.with)).toEqual([{ "persist-credentials": false, ref: "${{ github.sha }}" }]);
    expect(JSON.stringify(review)).not.toMatch(/secrets\.|head\.|"write"/);
  });

  it.each([
    ["true", "success", "success", true],
    ["false", "success", "skipped", true],
    ["true", "success", "failure", false],
    ["true", "success", "cancelled", false],
    ["true", "success", "skipped", false],
    ["", "failure", "skipped", false],
    ["", "success", "skipped", false],
  ])("with sensitive=%s, classify=%s and approval=%s, passes: %s", (SENSITIVE, CLASSIFY, APPROVAL, passes) => {
    const job = review.jobs["sensitive-review"];
    expect(job.if).toBe("always()");
    const run = () => execFileSync("bash", ["-e", "-c", job.steps[0].run], { env: { ...process.env, SENSITIVE, CLASSIFY, APPROVAL }, stdio: "pipe" });
    if (passes) expect(run).not.toThrow();
    else expect(run).toThrow();
  });
});
