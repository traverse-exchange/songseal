import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

const source = readFileSync(".github/workflows/release-desktop.yml", "utf8");
const doc = parseDocument(source);
describe("release and qualification workflow boundaries", () => {
  it("parses every workflow and pins external actions to immutable commits", () => {
    for (const name of readdirSync(".github/workflows").filter(name => name.endsWith(".yml"))) {
      const text = readFileSync(".github/workflows/" + name, "utf8");
      const parsed = parseDocument(text);
      expect(parsed.errors, name).toHaveLength(0);
      for (const match of text.matchAll(/uses:\s+([^\s]+)/g)) expect(match[1], name).toMatch(/@[a-f0-9]{40}$/);
    }
  });
  it("generates supply-chain evidence using the committed SBOM tool", () => {
    const workflow = doc.toJS();
    expect(workflow.jobs.gate).toBeDefined();
    expect(workflow.jobs["supply-chain"]).toBeDefined();
    const runs = workflow.jobs.gate.steps.map((step: {run?: string}) => step.run || "").join("\n");
    expect(runs).toContain("npm test");
    expect(runs).toContain("npm run build");
    expect(runs).toContain("npx --no-install cyclonedx-npm");
    expect(source).toContain("SHA256SUMS.txt");
  });
  it("limits write credentials to provenance and an explicitly authorized release job", () => {
    const workflow = doc.toJS();
    expect(workflow.permissions).toEqual({contents:"read"});
    expect(workflow.jobs["supply-chain"].permissions).toEqual({contents:"read", "id-token":"write", attestations:"write"});
    expect(workflow.jobs.release.permissions).toEqual({contents:"write"});
    expect(workflow.jobs.release.environment).toBe("public-beta");
    expect(workflow.on.workflow_dispatch.inputs.publish_release.default).toBe(false);
    expect(workflow.jobs.release.if).toContain("inputs.publish_release");
    expect(workflow.jobs.release.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(workflow.jobs.release.if).toContain("startsWith(github.ref, 'refs/tags/v')");
  });
  it("disables publishing during all installer builds", () => {
    const workflow = doc.toJS();
    const packaging = workflow.jobs.build.steps.find((step: {run?: string}) => step.run?.includes("matrix.npm_script"));
    expect(packaging.run).toMatch(/--publish never\s*$/);
  });
  it("uploads only finished installers", () => {
    const workflow = doc.toJS();
    const upload = workflow.jobs.build.steps.find((step: {name?: string}) => step.name === "Upload installer artifacts");
    const paths = upload.with.path.trim().split(/\s+/);
    expect(paths.sort()).toEqual(["release/*.deb", "release/*.dmg", "release/*.exe", "release/*.zip"]);
  });
  it("tests the installed app before any release", () => {
    const { jobs } = doc.toJS();
    expect(jobs.release.needs).toEqual(["supply-chain", "installed-app", "exchange", "evidence"]);
    expect(jobs["installed-app"].permissions).toEqual({contents:"read", attestations:"read", actions:"read"});
    const steps = jobs["installed-app"].steps as {name?: string; run?: string; if?: string}[];
    expect(steps.some(step => step.run?.includes("SHA256SUMS.txt"))).toBe(true);
    expect(steps.some(step => step.run?.includes("scripts/test-installed-app.sh"))).toBe(true);
    const attest = jobs["supply-chain"].steps.find((step: {name?: string}) => step.name === "Attest release artifacts");
    const verify = steps.find(step => step.run?.includes("gh attestation verify"));
    expect(attest.if).toBe("github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/tags/v')");
    expect(verify?.if).toBe(attest.if);
  });
  it("qualifies checked-in dependencies without downloading candidate manifests", () => {
    const text = readFileSync(".github/workflows/qualification.yml", "utf8");
    expect(text).toContain("github.event.pull_request.head.sha || github.sha");
    expect(text).toContain("npm ci");
    expect(text).toContain("check-dependency-audit.mjs");
    expect(text).toContain("classify-network-trace.py");
    expect(text).not.toMatch(/npm pkg set|package-lock=false|exact-candidate|run-id:|--no-sandbox/);
  });
  it("runs the kernel observer from a checksum-verified binary", () => {
    const text = readFileSync(".github/workflows/qualification.yml", "utf8");
    const collector = readFileSync("scripts/collect-network-trace.sh", "utf8");
    expect(text).toMatch(/BPFTRACE_SHA256: [a-f0-9]{64}\n/);
    expect(text).toContain("sha256sum --check --strict");
    expect(text).not.toMatch(/apt-get install[^\n]*\bbpftrace\b/);
    expect(collector).toContain("NETWORK_TRACE_BPFTRACE");
    expect(collector).not.toContain("BPFTRACE_STRLEN");
  });
  it("waits for the KVM device rule before checking emulator access", () => {
    const text = readFileSync(".github/workflows/build-mobile.yml", "utf8");
    expect(text).toMatch(/udevadm trigger --name-match=kvm --settle\n\s+test -r \/dev\/kvm/);
  });
  it("keeps Apple signing manual, limited to main, and unpublished", () => {
    const text = readFileSync(".github/workflows/apple-signed.yml", "utf8");
    const workflow = parseDocument(text).toJS();
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({contents:"read"});
    for (const job of Object.values(workflow.jobs) as {if: string; environment: string; env?: unknown; permissions?: unknown}[]) {
      expect(job.if).toBe("github.ref == 'refs/heads/main'");
      expect(job.environment).toBe("apple-signing");
      expect(job.env).toBeUndefined();
      expect(job.permissions).toBeUndefined();
    }
    expect(text).toContain("--publish never");
    expect(text).not.toMatch(/altool|destination -string upload|cache: npm/);
    for (const name of readdirSync(".github/workflows").filter(name => name !== "apple-signed.yml")) {
      expect(readFileSync(".github/workflows/" + name, "utf8"), name).not.toMatch(/secrets\.(CSC_|APPLE_)/);
    }
  });
});
