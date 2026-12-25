// The release manifest: which exact files may be published, and why.
// Usage: node scripts/release-manifest.mjs create DOWNLOADS OUTPUT_FILE
//        node scripts/release-manifest.mjs digest MANIFEST
//        node scripts/release-manifest.mjs check COMMIT PUBLISH_DIRECTORY
//        node scripts/release-manifest.mjs uploaded PUBLISH_DIRECTORY [published] < RELEASE_JSON
// DOWNLOADS holds the files of one "Release desktop" run, in installers/, evidence/ and signatures/.
// create and check need the gh command, signed in. docs/releases/README.md explains the steps.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const OWNER = "traverse-exchange";
export const ENVIRONMENT = "public-beta";
const BUILD_WORKFLOW = ".github/workflows/release-desktop.yml";
const ARTIFACTS = [
  ["songseal-release-supply-chain", "installers"],
  ["songseal-release-evidence", "evidence"],
  ["signatures-windows-latest", "signatures"],
  ["signatures-macos-latest", "signatures"],
];
const CHECKSUMS = "SHA256SUMS.txt";
const SBOM = "songseal-sbom.cdx.json";
const PLATFORMS = [
  { pattern: /-arm64(-mac\.zip|\.dmg)$/, platform: "Mac with Apple silicon", signed: true },
  { pattern: /(-mac\.zip|\.dmg)$/, platform: "Mac with Intel", signed: true },
  { pattern: /\.exe$/, platform: "Windows x64", signed: true },
  // Debian packages have no signature of their own. Their hash and provenance are checked instead.
  { pattern: /\.deb$/, platform: "Linux x64", signed: false },
];
/** What device tests must cover on every platform, from directive D-08. Each file needs its own "install". */
export const DEVICE_STEPS = {
  install: "First start on a device without Songseal",
  upgrade: "Upgrade from an older version, keeping its vault",
  "vault-recovery": "Restore an encrypted vault backup",
  "low-storage": "Save and import with almost no free space",
  interruption: "Sleep, close or restart during work",
  accessibility: "Keyboard, screen reader and text size",
  "songs-between-devices": "Open a song from another device, and the other way round",
  sharing: "Save or share a sealed song",
  "network-isolation": "Watch for network use, connected and disconnected",
};
const kindOf = (name) => PLATFORMS.find(({ pattern }) => pattern.test(name));

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const sorted = (value) => {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
};
/** The owner approves this number. It covers everything in the manifest except the approval itself. */
export function digestOf({ approval: _approval, ...rest }) {
  return sha256(JSON.stringify(sorted(rest)));
}

/** The part of the manifest that no person writes. `files` come from the disk, not from the record. */
export function describeBuild({ evidence, evidenceSha256, run, files, signatures }) {
  return {
    commit: evidence.commit,
    runId: run.id,
    runAttempt: run.run_attempt,
    automatedChecks: evidence.automatedChecks,
    evidenceSha256,
    checks: evidence.workflows.map(({ name, state, runId = null }) => ({ name, state, runId })),
    files: files.map((file) => {
      const kind = kindOf(file.name);
      const seen = signatures.find((item) => item.sha256 === file.sha256);
      return {
        ...file,
        platform: kind?.platform ?? null,
        signature: !kind?.signed ? "not used" : seen?.signature ?? "not recorded",
        signer: seen?.signer ?? null,
      };
    }),
  };
}

export function blankManifest(build) {
  return {
    manifestVersion: 1,
    build,
    release: { tag: "", scope: "", files: [] },
    deviceTests: [],
    securityReview: { result: "open", reviewer: "", reason: "", evidence: "" },
    residualRisks: [],
    approval: null,
  };
}

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isDate = (value) => isText(value) && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) && !Number.isNaN(Date.parse(value));

/** Every reason why this manifest does not allow a release. An empty list means that it does. */
export function problemsOf(manifest, withdrawn, signers) {
  if (manifest?.manifestVersion !== 1) return ["This is not a version 1 release manifest"];
  const { build, release, deviceTests, securityReview, residualRisks, approval } = manifest;
  if (!Array.isArray(build?.files) || !Array.isArray(build.checks) || !Array.isArray(release?.files) || !Array.isArray(deviceTests) || !Array.isArray(residualRisks)) {
    return ["The manifest lacks a whole section"];
  }
  const problems = [];
  const refuse = (condition, reason) => {
    if (condition) problems.push(reason);
  };

  const stepsPassedOn = (files) => new Set(deviceTests
    .filter((test) => test?.result === "passed" && Array.isArray(test.steps) && files.some((file) => file.sha256 === test.sha256))
    .flatMap((test) => test.steps));

  refuse(!/^[0-9a-f]{40}$/.test(build.commit), "The commit is not a full commit hash");
  const pulled = withdrawn.find(({ commit }) => commit === build.commit);
  refuse(pulled, `The candidate was withdrawn: ${pulled?.reason}`);
  refuse(build.automatedChecks !== "passed", `The automated checks say "${build.automatedChecks}"`);
  refuse(build.checks.length === 0, "No automated checks are listed");
  for (const { name, state } of build.checks) refuse(state !== "passed", `${name} says "${state}"`);
  for (const name of [CHECKSUMS, SBOM]) refuse(!build.files.some((file) => file.name === name), `${name} is missing from the build`);
  for (const file of build.files) refuse(file.provenance !== "verified", `${file.name}: its provenance is "${file.provenance}"`);

  // Never v*: GitHub runs the workflows of the tagged commit, and older ones publish on such a tag.
  const version = /^release-(\d+\.\d+\.\d+)(-[0-9a-z.]+)?$/.exec(release.tag)?.[1];
  refuse(!version, "The release has no valid tag");
  refuse(!isText(release.scope), "The release has no scope");
  refuse(release.files.length === 0, "The release names no files");
  refuse(new Set(release.files).size !== release.files.length, "The release names a file twice");
  for (const name of release.files) {
    const file = build.files.find((item) => item.name === name);
    if (!file?.platform) {
      problems.push(`${name}: this build made no such installer`);
      continue;
    }
    // GitHub renames other files on upload, and then they no longer match the list of hashes.
    refuse(!/^[\w.-]+$/.test(name), `${name}: GitHub would change this name`);
    refuse(version && !name.split(/[-_]/).some((part) => part === version || part.startsWith(`${version}.`)), `${name} is not version ${version}, as the tag says`);
    if (kindOf(name)?.signed) {
      const expected = signers[file.platform];
      refuse(file.signature !== "signed", `${name}: its signature is "${file.signature}"`);
      if (!isText(expected)) problems.push(`${name}: signers.json does not say who should sign for ${file.platform}`);
      else refuse(file.signer !== expected, `${name}: signed by "${file.signer}", not by "${expected}"`);
    }
    refuse(!stepsPassedOn([file]).has("install"), `${name}: no device test passed "install" on this exact file`);
  }
  const chosen = build.files.filter((file) => file.platform && release.files.includes(file.name));
  for (const platform of new Set(chosen.map((file) => file.platform))) {
    const passed = stepsPassedOn(chosen.filter((file) => file.platform === platform));
    const lacking = Object.keys(DEVICE_STEPS).filter((step) => !passed.has(step));
    refuse(lacking.length > 0, `${platform}: no device test passed ${lacking.join(", ")}`);
  }
  for (const [index, test] of deviceTests.entries()) {
    const label = `Device test ${index + 1}`;
    if (!["passed", "failed"].includes(test?.result) || ![test.device, test.system, test.tester, test.evidence].every(isText) || !isDate(test.testedAtUtc)) {
      problems.push(`${label} is incomplete`);
      continue;
    }
    const known = Array.isArray(test.steps) && test.steps.length > 0 && test.steps.every((step) => Object.hasOwn(DEVICE_STEPS, step));
    refuse(!known, `${label} does not name the steps done`);
    const file = build.files.find((item) => item.sha256 === test.sha256);
    refuse(!file, `${label} was done on a file that is not in this build`);
    // Files for one platform hold the same app, so leaving out the tested file does not remove the fault.
    const affected = file && chosen.some((item) => item === file || (item.platform === file.platform && !(test.steps?.length === 1 && test.steps[0] === "install")));
    refuse(affected && test.result === "failed", `${label} failed: ${file?.name} on ${test.device}`);
  }
  const reviewed = securityReview?.result === "accepted" && isText(securityReview.reviewer) && isText(securityReview.evidence);
  const deferred = securityReview?.result === "deferred" && isText(securityReview.reason);
  refuse(!reviewed && !deferred, "The security review is neither accepted, with a reviewer and evidence, nor deferred with a reason");
  refuse(residualRisks.length === 0 || !residualRisks.every(isText), "The remaining risks are not listed");

  if (!approval) problems.push("The owner has not approved this release");
  else {
    refuse(approval.by !== OWNER, "The approval is not the owner's");
    refuse(!isDate(approval.approvedAtUtc), "The approval has no date");
    refuse(deviceTests.some((test) => Date.parse(test?.testedAtUtc) > Date.parse(approval.approvedAtUtc)), "The approval is older than a device test");
    refuse(approval.digest !== digestOf(manifest), "The approval is for different contents: something changed after it was given");
  }
  return problems;
}

/** Why GitHub's own record does not show that the owner let this run publish. */
export function authorizationProblems(reviews) {
  const ours = reviews.filter((review) => review.environments.some(({ name }) => name === ENVIRONMENT));
  if (ours.some((review) => review.state === "rejected")) return [`The ${ENVIRONMENT} deployment was rejected`];
  if (ours.some((review) => review.state === "approved" && review.user?.login === OWNER)) return [];
  return [`GitHub has no approval by ${OWNER} for this run. Make the owner a required reviewer of the ${ENVIRONMENT} environment`];
}

/** Checks that ran again after the manifest was written, and no longer pass. */
export function laterFailures(checks, runs) {
  return checks.flatMap(({ name, runId }) => {
    const now = runs.filter((run) => run.name === name && run.id >= runId);
    if (!now.some((run) => run.id === runId)) return [`${name}: GitHub no longer has run ${runId}`];
    return now.filter((run) => run.conclusion !== "success").map((run) => `${name}: run ${run.id} now says "${run.conclusion ?? run.status}"`);
  });
}

/** Compares what GitHub received with the files that were checked. */
export function uploadProblems(files, assets) {
  const problems = files.flatMap(({ name, sha256: expected }) => {
    const asset = assets.find((item) => item.name === name);
    if (!asset) return [`${name} was not uploaded`];
    return asset.digest === `sha256:${expected}` ? [] : [`${name} has other contents on GitHub: ${asset.digest}`];
  });
  return [...problems, ...assets.filter(({ name }) => !files.some((file) => file.name === name)).map(({ name }) => `${name} should not be there`)];
}

export function releaseNotes({ build, release, deviceTests, securityReview, residualRisks }) {
  const tested = deviceTests.filter((test) => test.result === "passed").map((test) => `- ${test.device}, ${test.system}`);
  return [
    release.scope, "", `Built from commit ${build.commit}. \`release-manifest.json\` lists the exact files, checks and approval.`,
    "", "## Signed by", "",
    ...build.files.filter(({ name }) => release.files.includes(name)).map((file) => `- ${file.name}: ${file.signer ?? "no signature, check its hash and provenance"}`),
    "", "## Tested on", "", ...new Set(tested),
    "", "## Security review", "",
    securityReview.result === "accepted" ? `Accepted. Reviewer: ${securityReview.reviewer}` : `Not done. ${securityReview.reason}`,
    "", "## Known risks", "", ...residualRisks.map((risk) => `- ${risk}`), "",
  ].join("\n");
}

const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const listFiles = (directory) => fs.readdirSync(directory).sort()
  .map((name) => {
    const data = fs.readFileSync(path.join(directory, name));
    return { name, bytes: data.length, sha256: sha256(data) };
  });
const stopFor = (problems) => {
  if (problems.length === 0) return;
  console.error(["Refused:", ...problems.map((problem) => `- ${problem}`)].join("\n"));
  process.exit(1);
};

/** Works out the build part afresh from the downloaded files and GitHub. */
function inspect(downloads, repository, runId) {
  const evidenceFile = path.join(downloads, "evidence", "evidence.json");
  const evidence = readJson(evidenceFile);
  const run = JSON.parse(gh("api", `repos/${repository}/actions/runs/${runId}`));
  if (run.path.split("@")[0] !== BUILD_WORKFLOW || run.head_sha !== evidence.commit) {
    throw new Error(`Run ${runId} is not a "Release desktop" run of ${evidence.commit}`);
  }
  const signatureDirectory = path.join(downloads, "signatures");
  const signatures = fs.existsSync(signatureDirectory)
    ? fs.readdirSync(signatureDirectory).flatMap((name) => readJson(path.join(signatureDirectory, name))) : [];
  const installers = path.join(downloads, "installers");
  const files = listFiles(installers).map((file) => {
    let provenance = "verified";
    try {
      gh("attestation", "verify", path.join(installers, file.name), "--repo", repository, "--source-digest", evidence.commit,
        "--source-ref", "refs/heads/main", "--signer-workflow", `${repository}/${BUILD_WORKFLOW}`);
    } catch {
      provenance = "not verified";
    }
    return { ...file, provenance };
  });
  const listed = (evidence.installers?.rows ?? []).map(({ name, sha256: hash }) => `${hash} ${name}`).sort();
  const found = files.filter(({ name }) => name !== CHECKSUMS).map(({ name, sha256: hash }) => `${hash} ${name}`).sort();
  if (!isDeepStrictEqual(listed, found)) throw new Error("The evidence record is about other files");
  return { build: describeBuild({ evidence, evidenceSha256: sha256(fs.readFileSync(evidenceFile)), run, files, signatures }), run };
}

function check(commit, output, repository) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Give the full 40-character commit");
  const manifestFile = `docs/releases/${commit}.json`;
  if (!fs.existsSync(manifestFile)) stopFor([`There is no manifest for ${commit} in docs/releases`]);
  const manifest = readJson(manifestFile);
  const problems = problemsOf(manifest, readJson("docs/releases/withdrawn.json"), readJson("docs/releases/signers.json"));
  if (manifest.build?.commit !== commit) problems.push("The manifest is for another commit");
  stopFor(problems);
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), "release-"));
  for (const [artifact, directory] of ARTIFACTS) {
    gh("run", "download", String(manifest.build.runId), "--repo", repository, "--name", artifact, "--dir", path.join(downloads, directory));
  }
  const { build, run } = inspect(downloads, repository, manifest.build.runId);
  if (!isDeepStrictEqual(build, manifest.build)) problems.push("The files or their results differ from the manifest");
  if (run.status !== "completed" || run.conclusion !== "success") problems.push("The build run did not succeed");
  const runs = [];
  for (let page = 1; ; page++) {
    const found = JSON.parse(gh("api", `repos/${repository}/actions/runs?head_sha=${commit}&per_page=100&page=${page}`)).workflow_runs;
    runs.push(...found);
    if (found.length < 100) break;
  }
  problems.push(...laterFailures(build.checks, runs));
  const tagged = JSON.parse(gh("api", `repos/${repository}/commits/tags/${manifest.release.tag}`)).sha;
  if (tagged !== build.commit) problems.push(`${manifest.release.tag} points to ${tagged}, not to the approved commit`);
  const digest = digestOf(manifest);
  if (process.env.EXPECTED_DIGEST && process.env.EXPECTED_DIGEST !== digest) problems.push("The manifest changed while this run was waiting");
  if (process.env.PUBLISHING_RUN) {
    problems.push(...authorizationProblems(JSON.parse(gh("api", `repos/${repository}/actions/runs/${process.env.PUBLISHING_RUN}/approvals`))));
  }
  stopFor(problems);
  fs.mkdirSync(output);
  for (const name of [...manifest.release.files, CHECKSUMS, SBOM]) {
    fs.copyFileSync(path.join(downloads, "installers", name), path.join(output, name));
  }
  fs.copyFileSync(manifestFile, path.join(output, "release-manifest.json"));
  fs.writeFileSync(`${output}-notes.md`, releaseNotes(manifest));
  console.log(`Allowed: ${manifest.release.tag}, manifest ${digest}`);
}

function main([command, ...args]) {
  const repository = process.env.GITHUB_REPOSITORY || "traverse-exchange/songseal";
  if (command === "create" && args.length === 2) {
    const manifest = blankManifest(inspect(args[0], repository, process.env.GITHUB_RUN_ID).build);
    fs.writeFileSync(args[1], JSON.stringify(manifest, null, 2) + "\n");
  } else if (command === "digest" && args.length === 1) console.log(digestOf(readJson(args[0])));
  else if (command === "check" && args.length === 2) check(...args, repository);
  else if (command === "uploaded" && (args.length === 1 || args[1] === "published")) {
    const release = JSON.parse(fs.readFileSync(0, "utf8"));
    const problems = uploadProblems(listFiles(args[0]), release.assets);
    if (args[1] && !release.isImmutable) problems.push("The published files can still be replaced. Turn on immutable releases in the repository settings");
    stopFor(problems);
  }
  else throw new Error("Usage: release-manifest.mjs create | digest | check | uploaded. See the top of this file");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
