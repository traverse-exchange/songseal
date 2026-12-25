// Applies docs/MERGE_RULES.md.
// Usage: node scripts/merge-rules.mjs sensitive PULL_REQUEST   says whether the owner has to approve it
//        node scripts/merge-rules.mjs settings                 compares GitHub's settings with .github/rulesets
// Needs the gh command, signed in.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const read = (name) => JSON.parse(fs.readFileSync(new URL(`../.github/${name}`, import.meta.url), "utf8"));
/** Each entry is the start of a path. */
export const SENSITIVE = read("sensitive-files.json");
export const RULESETS = ["main", "release-tags", "retired-tags"].map((name) => read(`rulesets/${name}.json`));
export const ENVIRONMENT = "sensitive-change";
/** GitHub lists no more files than this for one pull request. */
const MOST_FILES = 3000;

/** The files that need the owner's approval. A file moved out of a sensitive place counts too. */
export function sensitiveFiles(files, starts = SENSITIVE) {
  if (files.length >= MOST_FILES) return ["(too many files to list)"];
  return files.flatMap((file) => [file.filename, file.previous_filename ?? []].flat())
    .filter((name) => starts.some((start) => name.startsWith(start)));
}

/** GitHub creates a missing environment with no protection, which would approve everything. */
export const asksSomeone = (environment) =>
  (environment.protection_rules ?? []).some((rule) => rule.type === "required_reviewers" && rule.reviewers?.length > 0);

/** Whether GitHub's settings hold everything written here. GitHub adds fields of its own, which are ignored. */
function holds(actual, wanted) {
  if (Array.isArray(wanted)) {
    return Array.isArray(actual) && actual.length === wanted.length && wanted.every((item) => actual.some((other) => holds(other, item)));
  }
  if (wanted === null || typeof wanted !== "object") return actual === wanted;
  return actual !== null && typeof actual === "object" && Object.entries(wanted).every(([key, value]) => holds(actual[key], value));
}

/** What differs between the settings on GitHub and the files here. */
export function differences(live, wanted = RULESETS) {
  return wanted.flatMap((ruleset) => {
    const found = live.find((item) => item.name === ruleset.name && item.target === ruleset.target);
    if (!found) return [`${ruleset.name}: there is no such ruleset`];
    return Object.entries(ruleset)
      // GitHub shows the bypass list only to people who can change it.
      .filter(([key, value]) => !(key === "bypass_actors" && found[key] === undefined) && !holds(found[key], value))
      .map(([key]) => `${ruleset.name}: "${key}" differs from .github/rulesets/${ruleset.name}.json`);
  });
}

function main([command, number]) {
  const repository = process.env.GITHUB_REPOSITORY || "traverse-exchange/songseal";
  const get = (url) => JSON.parse(execFileSync("gh", ["api", `repos/${repository}/${url}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  if (command === "settings") {
    const live = get("rulesets?per_page=100").map(({ id }) => get(`rulesets/${id}`));
    const found = differences(live);
    if (found.length > 0) throw new Error(`The merge rules on GitHub are not the agreed ones.\n${found.join("\n")}`);
    if (live.some((item) => item.bypass_actors === undefined)) console.log("Not checked: who may bypass the rules. Only the owner can see that.");
    console.log("The merge rules on GitHub match .github/rulesets.");
    return;
  }
  if (command !== "sensitive" || !/^\d+$/.test(number ?? "")) throw new Error("Usage: merge-rules.mjs sensitive PULL_REQUEST | settings");
  const files = [];
  for (let page = 1; ; page++) {
    const more = get(`pulls/${number}/files?per_page=100&page=${page}`);
    files.push(...more);
    if (more.length < 100) break;
  }
  const names = sensitiveFiles(files);
  if (names.length > 0 && !asksSomeone(get(`environments/${ENVIRONMENT}`))) {
    throw new Error(`The "${ENVIRONMENT}" environment has no required reviewer, so nobody would be asked. See docs/MERGE_RULES.md.`);
  }
  console.log(names.length > 0 ? `The owner has to approve changes to:\n${names.join("\n")}` : "No sensitive files changed.");
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `sensitive=${names.length > 0}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
