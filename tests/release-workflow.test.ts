import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

const WORKFLOW_PATH = resolve(".github/workflows/release-desktop.yml");

describe("release-desktop workflow", () => {
  const source = readFileSync(WORKFLOW_PATH, "utf8");
  const doc = parseDocument(source);

  it("parses as valid YAML", () => {
    expect(doc.errors).toHaveLength(0);
    expect(doc.toJS()).toBeTypeOf("object");
  });

  it("includes supply-chain gate and attestation jobs", () => {
    const workflow = doc.toJS() as {
      jobs: Record<string, { steps?: { uses?: string; run?: string }[] }>;
      permissions?: Record<string, string>;
    };
    expect(workflow.jobs.gate).toBeDefined();
    const buildYaml = workflow.jobs.build?.steps?.map((s) => JSON.stringify(s)).join(" ") ?? "";
    expect(buildYaml).toMatch(/matrix\.npm_script/);
    expect(workflow.jobs["supply-chain"]).toBeDefined();

    const gateRuns = workflow.jobs.gate?.steps?.map((s) => s.run ?? s.uses ?? "").join("\n") ?? "";
    expect(gateRuns).toMatch(/npm test/);
    expect(gateRuns).toMatch(/npm run build/);
    expect(gateRuns).toMatch(/cyclonedx-npm/);

    const supplySteps =
      workflow.jobs["supply-chain"]?.steps?.map((s) => s.run ?? s.uses ?? "").join("\n") ?? "";
    expect(supplySteps).toMatch(/SHA256SUMS/);
    expect(supplySteps).toMatch(/attest-build-provenance@v2/);

    expect(workflow.permissions?.["id-token"]).toBe("write");
    expect(workflow.permissions?.attestations).toBe("write");
  });

  it("keeps non-tag qualification runs from publishing", () => {
    const workflow = doc.toJS() as {
      jobs: Record<string, { if?: string; steps?: { uses?: string; run?: string }[] }>;
    };
    const packaging = workflow.jobs.build.steps?.find((step) =>
      step.run?.includes("matrix.npm_script"),
    );
    expect(packaging?.run).toMatch(/--publish never\s*$/);
    expect(workflow.jobs.release.if).toBe("startsWith(github.ref, 'refs/tags/v')");
    const publishAction = "softprops/action-gh-release";
    const postingJobs = Object.entries(workflow.jobs)
      .filter(([, job]) => job.steps?.some((step) => step.uses?.startsWith(publishAction)))
      .map(([job]) => job);
    expect(postingJobs).toEqual(["release"]);
  });

  it("declares expected top-level workflow keys", () => {
    const workflow = doc.toJS() as { on?: unknown; jobs?: unknown };
    expect(workflow.on).toBeDefined();
    expect(workflow.jobs).toBeDefined();
  });
});