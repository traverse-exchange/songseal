// What scripts/release-evidence.mjs has to know about Songseal.
import BUDGETS from "./budgets.mjs";

const each = (name, values) => values.map((value) => `${name} (${value})`);
/** Every job that must have run. A test keeps this in step with the workflow files. */
const EXPECTED = {
  CI: ["test"],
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
/** In Release desktop, this record itself and the job that publishes. */
const NOT_CHECKS = ["evidence record", "release"];
const NOT_COVERED = [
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
};
/** What a job's log has to say, and how often. A job that passed without saying it did not do its work. */
const REQUIRED = {
  CI: { test: { tests: 1, budgets: Object.keys(BUDGETS).length } },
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
};

export default {
  repository: "traverse-exchange/songseal",
  releaseWorkflow: { name: "Release desktop", file: "release-desktop.yml" },
  expected: EXPECTED,
  notChecks: NOT_CHECKS,
  notCovered: NOT_COVERED,
  required: REQUIRED,
  sbom: "songseal-sbom.cdx.json",
  sourceFiles: ["package.json", "package-lock.json", "public/THIRD_PARTY_NOTICES.txt"],
};
