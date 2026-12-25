// Records what is known about one exact commit and its installers, from GitHub's own results.
// Usage: node scripts/release-evidence.mjs COMMIT [INSTALLERS] [OUTPUT]
// Needs the gh command, signed in. INSTALLERS is an unpacked songseal-release-supply-chain.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const each = (name, values) => values.map((value) => `${name} (${value})`);
/** Every job that must have run. A test keeps this in step with the workflow files. */
export const EXPECTED = {
  CI: ["test", "conformance"],
  "Release qualification": [
    "dependency-audit",
    "offline-linux",
    ...each("browsers", ["safari", "firefox"]),
    ...each("desktop", [
      "windows-latest, desktop:dist:win", "macos-latest, desktop:dist:mac", "ubuntu-24.04, desktop:dist:linux",
    ]),
  ],
  "Mutation tests": each("mutation", [1, 2, 3]),
  "Build mobile": ["android", "ios"],
  "Release desktop": [
    "gate",
    ...each("build", [
      "macos-latest, desktop:dist:mac, songseal-macos",
      "windows-latest, desktop:dist:win, songseal-windows",
      "ubuntu-latest, desktop:dist:linux, songseal-linux",
    ]),
    "supply-chain",
    ...each("installed app", ["windows-latest", "macos-latest", "macos-15-intel", "ubuntu-24.04", "ubuntu-latest"]),
    ...each("songs from other systems", ["windows-latest", "ubuntu-24.04", "ubuntu-latest"]),
  ],
};
export const WORKFLOWS = Object.keys(EXPECTED);
/** In Release desktop, this record itself and the job that publishes. */
export const NOT_CHECKS = ["evidence record", "release"];
export const NOT_COVERED = [
  "Physical Windows, Linux, Mac, iPhone and Android devices",
  "Independent security review by a person",
  "Installer signing by Microsoft or Apple",
  "Known defects and accepted risks, which are listed in issue 13",
  "The owner's approval to publish",
];
/** Workflows that say nothing about whether a commit is ready, and why. A test refuses any other. */
export const LEFT_OUT = {
  "Signed Apple builds": "makes different files, only when the owner starts it",
  "Research interoperability": "tries other audio tools, for research",
  "Sensitive change review": "asks the owner about a pull request, before the commit is on main",
  "Merge rules": "checks the settings on GitHub, not the commit",
};
const BUDGETS = fs.readFileSync(new URL("check-budgets.mjs", import.meta.url), "utf8").match(/\{ mb: [\d.]+, seconds: [\d.]+ \}/g).length;
/** What a job's log has to say, and how often. A job that passed without saying it did not do its work. */
const requiredOf = (workflow, job) => ({
  CI: { test: { tests: 1, budgets: BUDGETS }, conformance: { tests: 1 } },
  "Release qualification": {
    "dependency-audit": { audit: 2 },
    "offline-linux": { network: 3 },
    "desktop (windows-latest, desktop:dist:win)": { network: 1 },
    "desktop (macos-latest, desktop:dist:mac)": { network: 1 },
  },
  "Mutation tests": Object.fromEntries(EXPECTED["Mutation tests"].map((name) => [name, { mutation: 1, harmlessMutations: 1 }])),
  "Build mobile": { android: { tests: 1, network: 1 }, ios: { tests: 1, network: 2 } },
  "Release desktop": {
    gate: { tests: 1 },
    ...Object.fromEntries(EXPECTED["Release desktop"].flatMap((name) =>
      name.startsWith("installed app") ? [[name, { appChecks: 20 }]] : name.startsWith("songs from") ? [[name, { appChecks: 2 }]] : [])),
  },
})[workflow]?.[job] ?? {};

/** Reads the facts worth recording from a job's log. What the log does not say is left out. */
export function readLog(log) {
  const lines = log.split(/\r?\n/).map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT\S+Z /, "").replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""));
  const all = (pattern) => lines.map((line) => pattern.exec(line)?.[1]).filter(Boolean);
  const details = {};
  const put = (key, values) => {
    if (values.length > 0) details[key] = values;
  };
  const image = lines.findIndex((line) => /^Image: /.test(line));
  if (image >= 0) {
    details.runner = `${lines[image].slice(7)} ${/^Version: (.+)/.exec(lines[image + 1] ?? "")?.[1] ?? ""}`.trim();
  }
  put("node", [...new Set(all(/^node: v([\d.]+)$/))]);
  put("electron", [...new Set(all(/ electron=([\d.]+) /))]);
  put("tests", all(/^\s+Tests\s+(.*\d+ passed.*)$/));
  put("skippedTests", all(/^ [✓↓] (tests\/.*\d+ skipped\).*)$/).map((line) => line.replace(/ \d+ms$/, "")));
  put("budgets", all(/^ok {4}(.+ of \d+ MB, .+)$/));
  put("appChecks", all(/^pass {2}(.+)$/));
  put("network", all(/^ {2}"passed": (true),$/));
  put("mutation", all(/^(\d+ of \d+ changes noticed by the tests)/));
  put("harmlessMutations", all(/^(\d+) known to be harmless\.$/));
  put("audit", all(/^\S*(audit-[a-z]+\.json: zero reported dependency vulnerabilities)$/));
  put("problems", all(/^(\s+Tests\s+.*\d+ failed.*|OVER .+|fail {2}.+|[1-9]\d* not noticed\..*|\S*audit-[a-z]+\.json: (?!zero reported).+)$/));
  if (lines.some((line) => /signing is skipped|skipped macOS application code signing/.test(line))) details.signing = "not signed";
  return details;
}

/** Adds what each job's log says. A log that lacks something required makes the workflow incomplete. */
export function addDetails(workflows, logOf) {
  return workflows.map((item) => {
    const lacking = [];
    const jobs = item.jobs.map((job) => {
      if (job.result !== "success") return job;
      let details;
      try {
        details = readLog(logOf(job));
      } catch {
        lacking.push(`${job.name}: the log could not be read`);
        return job;
      }
      for (const [key, least] of Object.entries(requiredOf(item.name, job.name))) {
        const found = details[key]?.length ?? 0;
        if (found < least) lacking.push(`${job.name}: ${key}, ${found} of at least ${least}`);
      }
      const { mutation, harmlessMutations } = details;
      if (mutation && harmlessMutations) {
        const [noticed, all] = mutation[0].match(/\d+/g).map(Number);
        if (noticed + Number(harmlessMutations[0]) !== all) lacking.push(`${job.name}: mutations that do not add up`);
      }
      return { ...job, details };
    });
    const wrong = jobs.some((job) => job.details?.problems);
    return { ...item, jobs, lacking, state: wrong ? "failed" : item.state === "passed" && lacking.length > 0 ? "incomplete" : item.state };
  });
}

const bad = (job) => !["success", "skipped", "unfinished"].includes(job.result);

function summarizeRun(name, run, jobs, own) {
  const every = jobs
    .filter((job) => name !== "Release desktop" || !NOT_CHECKS.includes(job.name))
    .map((job) => ({
      id: job.id,
      name: job.name,
      attempt: job.run_attempt,
      result: job.status === "completed" ? job.conclusion : "unfinished",
      url: job.html_url,
    }));
  // A new attempt lists every job again.
  const latest = Math.max(...every.map((job) => job.attempt));
  const newest = every.filter((job) => job.attempt === latest);
  const absent = EXPECTED[name].filter((expected) => !newest.some((job) => job.name === expected));
  const finished = own || run.status === "completed";
  let state = "incomplete";
  if (newest.some(bad) || (!own && finished && run.conclusion !== "success")) state = "failed";
  else if (finished && absent.length === 0 && newest.every((job) => job.result === "success")) state = "passed";
  return {
    state, finished, url: run.html_url, runId: run.id, absent,
    jobs: newest,
    earlierFailures: every.filter((job) => job.attempt < latest && bad(job)),
  };
}

/**
 * One run of each workflow, and what became of every other run of the same commit. `ownRun` is the
 * run making this record: the files come from it, so its results are the ones that count, and it
 * cannot have finished yet. Without it, the newest run counts.
 */
export function summarizeWorkflows(runs, jobsOf, ownRun = 0) {
  return WORKFLOWS.map((name) => {
    const [first, ...others] = runs
      .filter((run) => run.name === name)
      .sort((a, b) => Number(b.id === ownRun) - Number(a.id === ownRun) || b.id - a.id)
      .map((run) => summarizeRun(name, run, jobsOf(run.id), run.id === ownRun));
    if (!first) return { name, state: "missing", jobs: [], absent: EXPECTED[name], earlierFailures: [], otherRuns: [] };
    const waiting = first.state === "passed" && others.some((run) => !run.finished);
    return { name, ...first, state: waiting ? "incomplete" : first.state, otherRuns: others };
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

function detailLines(workflows) {
  const jobs = workflows.flatMap((item) => item.jobs.map((job) => ({ ...job, workflow: item.name })));
  const said = (key) => jobs.filter((job) => job.details?.[key]);
  const lines = [];
  const section = (title, rows) => {
    if (rows.length > 0) lines.push("", `## ${title}`, "", ...rows.map((row) => `- ${row}`));
  };
  const each = (key) => said(key).flatMap((job) => job.details[key].map((value) => `${job.workflow}, ${job.name}: ${value}`));
  section("Problems in the logs of jobs that passed", each("problems"));
  section("Tests", [
    ...each("tests"),
    ...new Set(said("skippedTests").flatMap((job) => job.details.skippedTests).map((line) => `Skipped: ${line}`)),
  ]);
  section("Mutation tests", said("mutation").map((job) =>
    `${job.name}: ${job.details.mutation[0]}, ${job.details.harmlessMutations?.[0] ?? 0} accepted in tests/mutation-survivors.json`));
  section("Memory and time budgets, measured in Node on Linux", each("budgets"));
  section("Dependency audit", each("audit"));
  section("Checks of the installed app", said("appChecks").map((job) => `${job.name}: ${job.details.appChecks.length} passed`));
  section("Network observations", said("network").map((job) => `${job.workflow}, ${job.name}: ${job.details.network.length} passed`));
  section("Installer signing", said("signing").map((job) => `${job.name}: ${job.details.signing}`));
  section("Build machines and tools", said("runner").map((job) =>
    [`${job.workflow}, ${job.name}: ${job.details.runner}`, ...(job.details.node ?? []).map((version) => `Node ${version}`),
      ...(job.details.electron ?? []).map((version) => `Electron ${version}`)].join(", ")));
  return lines;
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
    for (const lack of item.lacking ?? []) lines.push(`| ${item.name} | missing from the log: ${lack} | |`);
    for (const job of item.jobs) lines.push(`| ${item.name} | [${job.name}](${job.url}) | ${job.result} |`);
    for (const name of item.absent) lines.push(`| ${item.name} | ${name} | never appeared |`);
  }
  const failures = record.workflows.flatMap((item) => item.earlierFailures.map((job) => ({ ...job, workflow: item.name })));
  if (failures.length > 0) {
    lines.push("", "## Earlier attempts that did not pass", "");
    for (const job of failures) lines.push(`- ${job.workflow}, [${job.name}](${job.url}), attempt ${job.attempt}: ${job.result}`);
  }
  const others = record.workflows.flatMap((item) => item.otherRuns.map((run) => ({ ...run, workflow: item.name })));
  if (others.length > 0) {
    lines.push("", "## Other runs of this commit", "", "The files below do not come from these.", "");
    for (const run of others) {
      const failures = [...run.jobs.filter(bad), ...run.earlierFailures].map((job) => `${job.name}, attempt ${job.attempt}: ${job.result}`);
      const state = run.finished ? run.state : "still running";
      lines.push(`- ${run.workflow}, [run ${run.runId}](${run.url}): ${state}${failures.length > 0 ? `. ${failures.join("; ")}` : ""}`);
    }
  }
  lines.push(...detailLines(record.workflows), "", "## Files", "");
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
  const summary = summarizeWorkflows(all(`actions/runs?head_sha=${commit}&`, "workflow_runs"),
    (id) => all(`actions/runs/${id}/jobs?filter=all&`, "jobs"), Number(process.env.GITHUB_RUN_ID));
  const workflows = addDetails(summary, (job) => {
    const url = `repos/${repository}/actions/jobs/${job.id}/logs`;
    try {
      // Logs have colours, which newer versions of gh refuse to print unless told to.
      return run("gh", "api", "--allow-escape-sequences", url);
    } catch (error) {
      if (!/unknown flag/i.test(String(error.stderr))) throw error;
      return run("gh", "api", url);
    }
  });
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
