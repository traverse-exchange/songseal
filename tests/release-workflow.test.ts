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
  it("limits write credentials to provenance, and cannot publish what it builds", () => {
    const workflow = doc.toJS();
    expect(workflow.permissions).toEqual({contents:"read"});
    expect(workflow.jobs["supply-chain"].permissions).toEqual({contents:"read", "id-token":"write", attestations:"write"});
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.on.workflow_dispatch.inputs.sign_mac.default).toBe(false);
    expect(workflow.on.workflow_dispatch.inputs.sign_windows.default).toBe(false);
    for (const [name, job] of Object.entries(workflow.jobs) as [string, {permissions?: Record<string, string>}][]) {
      if (job.permissions?.["id-token"]) expect(["build", "supply-chain"], name).toContain(name);
    }
    expect(workflow.jobs.build.permissions).toEqual({contents:"read", "id-token":"write"});
  });
  it("starts nothing from a tag", () => {
    for (const name of readdirSync(".github/workflows")) {
      expect(parseDocument(readFileSync(".github/workflows/" + name, "utf8")).toJS().on.push?.tags, name).toBeUndefined();
    }
  });
  it("lets only the publishing workflow write releases, without building anything", () => {
    for (const name of readdirSync(".github/workflows").filter(name => name !== "publish-release.yml")) {
      expect(readFileSync(".github/workflows/" + name, "utf8"), name).not.toMatch(/contents: write|write-all|gh release|action-gh-release/);
    }
    const text = readFileSync(".github/workflows/publish-release.yml", "utf8");
    const { on, permissions, jobs } = parseDocument(text).toJS();
    expect(Object.keys(on)).toEqual(["workflow_dispatch"]);
    expect(permissions).toEqual({contents:"read"});
    expect(jobs.check.permissions).toEqual({contents:"read", actions:"read", attestations:"read"});
    expect(jobs.publish.permissions).toEqual({contents:"write", actions:"read", attestations:"read"});
    expect(jobs.publish.environment).toBe("public-beta");
    expect(jobs.publish.needs).toBe("check");
    for (const job of Object.values(jobs) as {if: string}[]) expect(job.if).toBe("github.ref == 'refs/heads/main'");
    expect(text).not.toMatch(/npm |electron-builder|run: .*\$\{\{/);
    const runs = jobs.publish.steps.map((step: {run?: string}) => step.run ?? "").join("\n");
    const order = ["release-manifest.mjs check", "gh release create", "release-manifest.mjs uploaded", "--draft=false", "uploaded publish published"].map(part => runs.indexOf(part));
    expect(order.every((at, index) => at > (order[index - 1] ?? -1))).toBe(true);
    const recheck = jobs.publish.steps.find((step: {run?: string}) => step.run?.includes("release-manifest.mjs check"));
    expect(Object.keys(recheck.env).sort()).toEqual(["COMMIT", "EXPECTED_DIGEST", "GH_TOKEN", "PUBLISHING_RUN"]);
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
  it("tests the installed app before the manifest is written", () => {
    const { jobs } = doc.toJS();
    expect(jobs.evidence.needs).toEqual(["gate", "build", "supply-chain", "installed-app", "exchange"]);
    expect(jobs.evidence.steps.some((step: {run?: string}) => step.run?.includes("release-manifest.mjs create"))).toBe(true);
    expect(jobs["installed-app"].permissions).toEqual({contents:"read", attestations:"read", actions:"read"});
    const steps = jobs["installed-app"].steps as {name?: string; run?: string; if?: string}[];
    expect(steps.some(step => step.run?.includes("SHA256SUMS.txt"))).toBe(true);
    expect(steps.some(step => step.run?.includes("scripts/test-installed-app.sh"))).toBe(true);
    const attest = jobs["supply-chain"].steps.find((step: {name?: string}) => step.name === "Attest release artifacts");
    const verify = steps.find(step => step.run?.includes("gh attestation verify"));
    expect(attest.if).toBe("github.ref == 'refs/heads/main'");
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
    expect(collector).toContain("SONGSEAL_BPFTRACE");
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
    expect(text).not.toMatch(/altool|destination -string upload|cache: npm/);
    for (const name of readdirSync(".github/workflows").filter(name => !["apple-signed.yml", "release-desktop.yml"].includes(name))) {
      expect(readFileSync(".github/workflows/" + name, "utf8"), name).not.toMatch(/secrets\.(CSC_|APPLE_)/);
    }
  });
  it("signs the Mac app where it is tested, only on request and with the keys in two steps", () => {
    const { jobs } = doc.toJS();
    const mac = "inputs.sign_mac && matrix.artifact_name == 'songseal-macos'";
    const windows = "inputs.sign_windows && matrix.artifact_name == 'songseal-windows'";
    expect(jobs.build.environment).toBe("${{ " + mac + " && 'apple-signing' || " + windows + " && 'windows-signing' || '' }}");
    for (const [name, job] of Object.entries(jobs) as [string, {steps: {if?: string}[]}][]) {
      const withKeys = job.steps.filter(step => /secrets\./.test(JSON.stringify(step)));
      expect(withKeys.map(step => step.if), name).toEqual(name === "build" ? [mac, mac] : []);
    }
    const sign = jobs.build.steps.find((step: {run?: string}) => step.run?.includes("electron-builder --mac"));
    expect(sign.run).toContain("forceCodeSigning=true");
    expect(sign.run).toContain("--publish never");
    expect(sign.run).not.toContain("npm run");
  });
  it("signs the Windows app without a stored key, only on request, before anything hashes it", () => {
    const { jobs } = doc.toJS();
    const steps = jobs.build.steps as {name?: string; run?: string; if?: string}[];
    const windows = "inputs.sign_windows && matrix.artifact_name == 'songseal-windows'";
    const at = (part: string) => steps.findIndex(step => step.run?.includes(part) || step.name === part);
    const order = [at("Build the Windows app before signing in to Azure"), at("azureSignOptions"), at("Get-AuthenticodeSignature"), at("Upload installer artifacts")];
    expect(order.every((index, place) => index > (order[place - 1] ?? -1))).toBe(true);
    for (const index of order.slice(0, 3)) expect(steps[index].if).toBe(windows);
    const sign = steps[order[1]].run ?? "";
    expect(sign).toContain("--publish never");
    expect(sign).toContain("forceCodeSigning=true");
    expect(sign).not.toContain("npm run");
    expect(source).not.toMatch(/AZURE_CLIENT_SECRET|secrets\.(AZURE|SIGNING)/);
    // Only the requested system's packages skip the unsigned build.
    expect(steps[at("matrix.npm_script")].if).toBe("${{ !(inputs.sign_mac && matrix.artifact_name == 'songseal-macos') && !(" + windows + ") }}");
    for (const name of readdirSync(".github/workflows").filter(name => name !== "release-desktop.yml")) {
      expect(readFileSync(".github/workflows/" + name, "utf8"), name).not.toMatch(/windows-signing|az login/);
    }
  });
  it("reads signatures from the files that were attested", () => {
    const steps = doc.toJS().jobs["installed-app"].steps as {run?: string}[];
    const at = (part: string) => steps.findIndex(step => step.run?.includes(part));
    expect(at("record-signatures.mjs")).toBeGreaterThan(at("SHA256SUMS.txt"));
  });
});
