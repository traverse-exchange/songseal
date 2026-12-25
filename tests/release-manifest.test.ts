import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script without types
import { authorizationProblems, blankManifest, describeBuild, DEVICE_STEPS, digestOf, laterFailures, problemsOf, uploadProblems } from "../scripts/release-manifest.mjs";

const withdrawn = JSON.parse(readFileSync("docs/releases/withdrawn.json", "utf8"));
const signers = { "Windows x64": "CN=Someone", "Mac with Apple silicon": "Apple team X" };
const hash = (letter: string) => letter.repeat(64);
const DEB = "songseal_1.0.0_amd64.deb";
const EXE = "Songseal-Setup-1.0.0.exe";
const DMG = "Songseal-1.0.0-arm64.dmg";
const names: [string, string][] = [[EXE, "a"], [DMG, "b"], [DEB, "c"], ["SHA256SUMS.txt", "d"], ["songseal-sbom.cdx.json", "e"]];
const build = () => describeBuild({
  evidence: { commit: "1".repeat(40), automatedChecks: "passed", workflows: [{ name: "CI", state: "passed", runId: 1 }] },
  evidenceSha256: hash("f"),
  run: { id: 10, run_attempt: 1 },
  files: names.map(([name, letter]) => ({ name, bytes: 1, sha256: hash(letter), provenance: "verified" })),
  signatures: [
    { sha256: hash("a"), signature: "signed", signer: "CN=Someone" },
    { sha256: hash("b"), signature: "signed", signer: "Apple team X" },
  ],
});
const test = (letter: string) => ({
  device: "A computer", system: "Some system 1", tester: "Someone", testedAtUtc: "2027-01-01T10:00:00Z", sha256: hash(letter), result: "passed", evidence: "https://example.org",
  steps: Object.keys(DEVICE_STEPS),
});
type Manifest = any;
const approve = (manifest: Manifest) => {
  manifest.approval = { by: "traverse-exchange", approvedAtUtc: "2027-01-02T10:00:00Z", digest: digestOf(manifest) };
  return manifest;
};
const complete = (): Manifest => approve({
  ...blankManifest(build()),
  release: { tag: "release-1.0.0-beta.1", scope: "Public beta", files: [EXE, DMG, DEB] },
  deviceTests: [test("a"), test("b"), test("c")],
  securityReview: { result: "accepted", reviewer: "A person", reason: "", evidence: "https://example.org" },
  residualRisks: ["Songs are stored unencrypted"],
});
/** Changes a complete manifest, then has the owner approve the result, so only the change can be refused. */
const changed = (change: (manifest: Manifest) => void) => {
  const manifest = complete();
  change(manifest);
  return problemsOf(approve(manifest), withdrawn, signers).join("\n");
};
const fileOf = (manifest: Manifest, name: string) => manifest.build.files.find((file: { name: string }) => file.name === name);

describe("the release manifest", () => {
  it("allows a release only when everything is there", () => {
    expect(problemsOf(complete(), withdrawn, signers)).toEqual([]);
    expect(changed(() => {})).toBe("");
  });

  it.each<[string, string, (manifest: Manifest) => void]>([
    ["a withdrawn candidate that passed every check", "withdrawn", (m) => { m.build.commit = "4db0792ce6035d86ecf37397ffcac8adab756272"; }],
    ["checks that did not pass", 'automated checks say "incomplete"', (m) => { m.build.automatedChecks = "incomplete"; }],
    ["one workflow that did not pass", 'CI says "failed"', (m) => { m.build.checks[0].state = "failed"; }],
    ["no checks", "No automated checks", (m) => { m.build.checks = []; }],
    ["an unsigned Windows installer", `${EXE}: its signature is "unsigned"`, (m) => { fileOf(m, EXE).signature = "unsigned"; }],
    ["an invalid Mac signature", `${DMG}: its signature is "invalid"`, (m) => { fileOf(m, DMG).signature = "invalid"; }],
    ["a signature by nobody", "not by \"Apple team X\"", (m) => { fileOf(m, DMG).signer = null; }],
    ["a valid signature by someone else", 'signed by "CN=Unrelated Company Ltd"', (m) => { fileOf(m, EXE).signer = "CN=Unrelated Company Ltd"; }],
    ["a tag that starts older workflows", "no valid tag", (m) => { m.release.tag = "v1.0.0"; }],
    ["a tag for another version", "is not version 9.9.9", (m) => { m.release.tag = "release-9.9.9"; }],
    ["a tag for the start of another version", "is not version 1.0.0", (m) => { fileOf(m, DEB).name = m.release.files[2] = "songseal_1.0.01_amd64.deb"; }],
    ["a device test newer than the approval", "older than a device test", (m) => { m.deviceTests[0].testedAtUtc = "2027-02-01T10:00:00Z"; }],
    ["a file without provenance", 'provenance is "not verified"', (m) => { fileOf(m, DEB).provenance = "not verified"; }],
    ["no list of hashes", "SHA256SUMS.txt is missing", (m) => { m.build.files = m.build.files.filter((file: { name: string }) => file.name !== "SHA256SUMS.txt"); }],
    ["a file that was not built", "made no such installer", (m) => { m.release.files.push("other.exe"); }],
    ["a name that GitHub changes", "GitHub would change", (m) => { fileOf(m, EXE).name = m.release.files[0] = "Songseal Setup.exe"; }],
    ["no files", "names no files", (m) => { m.release.files = []; }],
    ["the same file twice", "twice", (m) => { m.release.files.push(DEB); }],
    ["a bad tag", "no valid tag", (m) => { m.release.tag = "latest"; }],
    ["no scope", "no scope", (m) => { m.release.scope = " "; }],
    ["a file without a device test", `${DEB}: no device test`, (m) => { m.deviceTests.pop(); }],
    ["a device test of another build", "not in this build", (m) => { m.deviceTests[0].sha256 = hash("9"); }],
    ["a quick look instead of the whole list", "Linux x64: no device test passed upgrade, vault-recovery, low-storage", (m) => { m.deviceTests[2].steps = ["install"]; }],
    ["one step that nobody did", "Windows x64: no device test passed network-isolation", (m) => { m.deviceTests[0].steps.pop(); }],
    ["a device test without steps", "Device test 1 does not name", (m) => { delete m.deviceTests[0].steps; }],
    ["a device test with an unknown step", "Device test 1 does not name", (m) => { m.deviceTests[0].steps.push("looked at it"); }],
    ["a failed device test beside a passed one", "Device test 4 failed", (m) => { m.deviceTests.push({ ...test("a"), result: "failed" }); }],
    ["a device test without a tester", "Device test 1 is incomplete", (m) => { m.deviceTests[0].tester = ""; }],
    ["an open security review", "security review", (m) => { m.securityReview.result = "open"; }],
    ["a review without evidence", "security review", (m) => { m.securityReview.evidence = ""; }],
    ["a review deferred without a reason", "security review", (m) => { m.securityReview.result = "deferred"; }],
    ["no stated risks", "remaining risks", (m) => { m.residualRisks = []; }],
    ["a missing section", "lacks a whole section", (m) => { delete m.deviceTests; }],
  ])("refuses %s, even if the owner approved it", (_what, reason, change) => {
    expect(changed(change)).toContain(reason);
  });

  it("lets the owner defer the security review with a reason, and leave out a file that failed", () => {
    expect(changed((m) => { m.securityReview = { result: "deferred", reason: "Closed beta first" }; })).toBe("");
    expect(changed((m) => { m.release.files = [EXE, DEB]; m.deviceTests[1].result = "failed"; })).toBe("");
  });

  it("counts a failure against every file with the same app, unless only installing failed", () => {
    const zip = "Songseal-1.0.0-arm64-mac.zip";
    const withFailedImage = (steps: string[]) => changed((m) => {
      m.build.files.push({ ...fileOf(m, DMG), name: zip, sha256: hash("7") });
      m.release.files = [zip, EXE, DEB];
      m.deviceTests.push(test("7"), { ...test("b"), steps, result: "failed" });
    });
    expect(withFailedImage(["install"])).toBe("");
    expect(withFailedImage(["vault-recovery"])).toContain("failed");
    expect(withFailedImage(["install", "vault-recovery"])).toContain("failed");
  });

  it("refuses signed files until the owner names the signers", () => {
    expect(JSON.parse(readFileSync("docs/releases/signers.json", "utf8"))).toHaveProperty("Windows x64");
    expect(problemsOf(complete(), withdrawn, {}).join("\n")).toContain("does not say who should sign for Windows x64");
  });

  it("notices a check that ran again and no longer passes", () => {
    const checks = [{ name: "CI", state: "passed", runId: 5 }];
    const run = { id: 5, name: "CI", status: "completed", conclusion: "success" };
    expect(laterFailures(checks, [run, { ...run, id: 4, conclusion: "failure" }, { ...run, id: 6, name: "Other", conclusion: "failure" }])).toEqual([]);
    expect(laterFailures(checks, [{ ...run, conclusion: "failure" }])).toHaveLength(1);
    expect(laterFailures(checks, [run, { ...run, id: 6, conclusion: null, status: "queued" }])).toHaveLength(1);
    expect(laterFailures(checks, [])).toHaveLength(1);
  });

  it("shares the steps between files for one platform, but wants each file installed", () => {
    const zip = "Songseal-1.0.0-arm64-mac.zip";
    const withZip = (steps: string[]) => changed((m) => {
      m.build.files.push({ ...fileOf(m, DMG), name: zip, sha256: hash("7") });
      m.release.files.push(zip);
      m.deviceTests.push({ ...test("7"), steps });
    });
    expect(withZip(["install"])).toBe("");
    expect(withZip(["sharing"])).toBe(`${zip}: no device test passed "install" on this exact file`);
  });

  it("explains every step in the instructions", () => {
    const guide = readFileSync("docs/releases/README.md", "utf8");
    for (const [step, meaning] of Object.entries(DEVICE_STEPS)) expect(guide).toContain(`| \`${step}\` | ${meaning} |`);
  });

  it("refuses a missing or incomplete approval", () => {
    const refused = (approval: unknown) => problemsOf({ ...complete(), approval }, withdrawn, signers).join("\n");
    const { approval } = complete();
    expect(refused(null)).toContain("has not approved");
    expect(refused({})).toContain("not the owner's");
    expect(refused({ ...approval, by: "someone" })).toContain("not the owner's");
    expect(refused({ ...approval, approvedAtUtc: undefined })).toContain("no date");
    expect(refused({ ...approval, digest: undefined })).toContain("different contents");
  });

  it.each<[string, (manifest: Manifest) => void]>([
    ["a file's hash", (m) => { fileOf(m, DEB).sha256 = m.deviceTests[2].sha256 = hash("9"); }],
    ["the scope", (m) => { m.release.scope = "Everyone"; }],
    ["the risks", (m) => { m.residualRisks.push("Another"); }],
    ["the build run", (m) => { m.build.runAttempt = 2; }],
  ])("cancels the approval when %s changes", (_what, change) => {
    const manifest = complete();
    change(manifest);
    expect(problemsOf(manifest, withdrawn, signers)).toEqual([expect.stringContaining("different contents")]);
  });

  it("keeps the approval when only the order of the fields changes", () => {
    const manifest = complete();
    expect(digestOf(Object.fromEntries(Object.entries(manifest).reverse()))).toBe(manifest.approval.digest);
  });

  it("refuses the current candidate, whose record passed, for everything a person still has to do", () => {
    const evidence = JSON.parse(readFileSync("docs/evidence/8a18250.json", "utf8"));
    const manifest = blankManifest(describeBuild({ evidence, evidenceSha256: "", run: { id: 51529300466, run_attempt: 1 }, files: evidence.installers.rows, signatures: [] }));
    manifest.release.files = [DEB, DMG];
    const problems = problemsOf(manifest, withdrawn, signers).join("\n");
    expect(problems).toContain(`${DMG}: its signature is "not recorded"`);
    expect(problems).toContain(`${DEB}: no device test passed`);
    expect(problems).toContain("The owner has not approved");
    expect(problems).not.toContain("automated checks");
  });

  it("needs GitHub's own record that the owner let the run continue", () => {
    const review = { state: "approved", user: { login: "traverse-exchange" }, environments: [{ name: "public-beta" }] };
    expect(authorizationProblems([review])).toEqual([]);
    expect(authorizationProblems([])).toHaveLength(1);
    expect(authorizationProblems([{ ...review, user: { login: "someone" } }])).toHaveLength(1);
    expect(authorizationProblems([{ ...review, environments: [{ name: "other" }] }])).toHaveLength(1);
    expect(authorizationProblems([review, { ...review, state: "rejected" }])).toHaveLength(1);
  });

  it("compares what GitHub received with what was checked", () => {
    const files = [{ name: DEB, sha256: hash("c") }];
    const asset = { name: DEB, digest: `sha256:${hash("c")}` };
    expect(uploadProblems(files, [asset])).toEqual([]);
    expect(uploadProblems(files, [])).toHaveLength(1);
    expect(uploadProblems(files, [{ ...asset, digest: `sha256:${hash("d")}` }])).toHaveLength(1);
    expect(uploadProblems(files, [{ ...asset, digest: null }])).toHaveLength(1);
    expect(uploadProblems(files, [asset, { ...asset, name: "extra" }])).toHaveLength(1);
  });
});
