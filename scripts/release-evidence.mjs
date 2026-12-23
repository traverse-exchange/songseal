// Records what is known about one exact commit and its installers, from GitHub's own results.
// Usage: node scripts/release-evidence.mjs COMMIT [INSTALLERS] [OUTPUT]
// Needs the gh command, signed in. INSTALLERS is an unpacked songseal-release-supply-chain.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const WORKFLOWS = ["CI", "Release qualification", "Build mobile", "Release desktop"];
/** Left out because they are this record itself, or only run when publishing. */
const NOT_CHECKS = new Set(["evidence record", "release"]);
export const NOT_COVERED = [
  "Physical Windows, Linux, Mac, iPhone and Android devices",
  "Independent security review by a person",
  "Installer signing by Microsoft or Apple",
  "The owner's approval to publish",
];

/**
 * Newest run of each workflow, with every job of its latest attempt, and any earlier attempt that
 * did not pass. `ownRun` is the run making this record, which cannot have finished yet.
 */
export function summarizeWorkflows(runs, jobsOf, ownRun = 0) {
  return WORKFLOWS.map((name) => {
    const run = runs.filter((item) => item.name === name).sort((a, b) => b.id - a.id)[0];
    if (!run) return { name, state: "missing", jobs: [], earlierFailures: [] };
    const every = jobsOf(run.id).filter((job) => !NOT_CHECKS.has(job.name)).map((job) => ({
      name: job.name,
      attempt: job.run_attempt,
      result: job.status === "completed" ? job.conclusion : "unfinished",
      url: job.html_url,
    }));
    // A new attempt lists every job again.
    const latest = Math.max(...every.map((job) => job.attempt));
    const jobs = every.filter((job) => job.attempt === latest);
    const bad = (job) => !["success", "skipped", "unfinished"].includes(job.result);
    let state = "incomplete";
    if (jobs.some(bad)) state = "failed";
    else if (jobs.length > 0 && jobs.every((job) => job.result === "success") &&
      (run.status === "completed" || run.id === ownRun)) state = "passed";
    return {
      name, state, url: run.html_url, runId: run.id, jobs,
      earlierFailures: every.filter((job) => job.attempt < latest && bad(job)),
    };
  });
}

/** Compares the installers with the list of hashes published beside them. */
export function compareWithList(files, list) {
  const listed = new Map(
    list.trim().split("\n").filter(Boolean).map((line) => {
      const [, sha256, name] = /^([0-9a-f]{64}) [ *](.+)$/.exec(line) ?? [];
      if (!name) throw new Error(`SHA256SUMS.txt has a line that cannot be read: ${line}`);
      return [name, sha256];
    }),
  );
  const rows = files.map((file) => ({ ...file, matchesList: listed.get(file.name) === file.sha256 }));
  return { rows, missing: [...listed.keys()].filter((name) => !files.some((file) => file.name === name)) };
}

/** "passed" means only that every automated check here passed. It never means ready to publish. */
export function overall(workflows, installers) {
  const files = installers?.rows ?? [];
  const wrong = files.some((file) => !file.matchesList || file.provenance === "failed");
  if (wrong || installers?.missing.length || workflows.some((item) => item.state === "failed")) return "failed";
  const complete = files.length > 0 && files.every((file) => file.provenance === "verified");
  return complete && workflows.every((item) => item.state === "passed") ? "passed" : "incomplete";
}

export function toMarkdown(record) {
  const lines = [
    `# Evidence for ${record.commit}`,
    "",
    `Automated checks: **${record.automatedChecks}**. Recorded ${record.recordedAtUtc}.`,
    "",
    "This is not an approval to publish. It says nothing about:",
    ...record.notCovered.map((item) => `- ${item}`),
    "",
    "## Checks",
    "",
    "| Workflow | Job | Result |",
    "|---|---|---|",
  ];
  for (const item of record.workflows) {
    if (item.state !== "passed") lines.push(`| ${item.name} | **whole workflow** | **${item.state}** |`);
    for (const job of item.jobs) lines.push(`| ${item.name} | [${job.name}](${job.url}) | ${job.result} |`);
  }
  const failures = record.workflows.flatMap((item) => item.earlierFailures.map((job) => ({ ...job, workflow: item.name })));
  if (failures.length > 0) {
    lines.push("", "## Earlier attempts that did not pass", "");
    for (const job of failures) lines.push(`- ${job.workflow}, [${job.name}](${job.url}), attempt ${job.attempt}: ${job.result}`);
  }
  lines.push("", "## Files", "");
  if (record.installers) {
    lines.push("| File | Bytes | SHA-256 | Matches SHA256SUMS.txt | Provenance |", "|---|---|---|---|---|");
    for (const file of record.installers.rows) {
      lines.push(`| ${file.name} | ${file.bytes} | \`${file.sha256}\` | ${file.matchesList ? "yes" : "NO"} | ${file.provenance} |`);
    }
    for (const name of record.installers.missing) lines.push(`| ${name} | | | MISSING | |`);
  } else lines.push("No installers were given.");
  lines.push("", "## Source", "", "| File | SHA-256 |", "|---|---|");
  for (const [name, sha256] of Object.entries(record.source)) lines.push(`| ${name} | \`${sha256}\` |`);
  if (record.sbomComponents !== null) lines.push("", `The dependency list (SBOM) names ${record.sbomComponents} components.`);
  return lines.join("\n") + "\n";
}

const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function main([commit, installersDirectory, output = "release-evidence"]) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) throw new Error("Give the full 40-character commit");
  if (run("git", "rev-parse", "HEAD").trim() !== commit || run("git", "status", "--porcelain", "--untracked-files=no").trim()) {
    throw new Error("Check out exactly that commit first, with no changes");
  }
  const repository = process.env.GITHUB_REPOSITORY || "traverse-exchange/songseal";
  const all = (url, key) => {
    const items = [];
    for (let page = 1; ; page++) {
      const found = JSON.parse(run("gh", "api", `repos/${repository}/${url}per_page=100&page=${page}`))[key];
      items.push(...found);
      if (found.length < 100) return items;
    }
  };
  const provenance = (file) => {
    try {
      run("gh", "attestation", "verify", file, "--repo", repository, "--source-digest", commit,
        "--signer-workflow", `${repository}/.github/workflows/release-desktop.yml`);
      return "verified";
    } catch (error) {
      // Builds from other branches have none, by design.
      return /no attestations found|HTTP 404/i.test(String(error.stderr)) ? "none" : "failed";
    }
  };
  let installers = null;
  let sbomComponents = null;
  if (installersDirectory && fs.existsSync(path.join(installersDirectory, "SHA256SUMS.txt"))) {
    const at = (name) => path.join(installersDirectory, name);
    const files = fs.readdirSync(installersDirectory).filter((name) => name !== "SHA256SUMS.txt").sort()
      .map((name) => ({ name, bytes: fs.statSync(at(name)).size, sha256: sha256(at(name)), provenance: provenance(at(name)) }));
    installers = compareWithList(files, fs.readFileSync(at("SHA256SUMS.txt"), "utf8"));
    if (fs.existsSync(at("songseal-sbom.cdx.json"))) {
      sbomComponents = JSON.parse(fs.readFileSync(at("songseal-sbom.cdx.json"), "utf8")).components.length;
    }
  }
  const workflows = summarizeWorkflows(all(`actions/runs?head_sha=${commit}&`, "workflow_runs"),
    (id) => all(`actions/runs/${id}/jobs?filter=all&`, "jobs"), Number(process.env.GITHUB_RUN_ID));
  const record = {
    commit,
    recordedAtUtc: new Date().toISOString(),
    automatedChecks: overall(workflows, installers),
    notCovered: NOT_COVERED,
    workflows,
    installers,
    sbomComponents,
    source: Object.fromEntries(["package.json", "package-lock.json", "public/THIRD_PARTY_NOTICES.txt"]
      .map((name) => [name, sha256(name)])),
  };
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, "evidence.json"), JSON.stringify(record, null, 2) + "\n");
  fs.writeFileSync(path.join(output, "evidence.md"), toMarkdown(record));
  console.log(toMarkdown(record));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
