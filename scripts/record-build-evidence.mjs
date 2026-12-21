import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
async function hash(file) {
  const value = createHash("sha256");
  for await (const chunk of createReadStream(file)) value.update(chunk);
  return value.digest("hex");
}
async function artifacts(directory) {
  if (!existsSync(directory)) return [];
  const rows = [];
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, item.name);
    if (item.isDirectory()) rows.push(...await artifacts(file));
    else if (/\.(exe|dmg|zip|deb|AppImage|apk|aab|asar|blockmap)$/.test(file)) rows.push({file, bytes: statSync(file).size, sha256: await hash(file)});
  }
  return rows;
}
const report = {
  recordedAtUtc: new Date().toISOString(),
  context: process.env.GITHUB_ACTIONS === "true" ? "github-actions-job" : "local-observation",
  runId: process.env.GITHUB_RUN_ID || null,
  provenance: "Checkout and artifact observation; verify the build job or signed provenance separately",
  commit: execFileSync("git", ["rev-parse", "HEAD"], {encoding:"utf8"}).trim(),
  sourceChanges: execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {encoding:"utf8"}).trim(),
  platform: process.platform, architecture: process.arch, node: process.version,
  manifestSha256: await hash("package.json"), lockfileSha256: await hash("package-lock.json"),
  artifacts: await artifacts(process.argv[2] || "release"),
};
mkdirSync("qa-evidence", { recursive: true });
writeFileSync("qa-evidence/build.json", JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
