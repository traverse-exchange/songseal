import { readFileSync } from "node:fs";
for (const file of process.argv.slice(2)) {
  const report = JSON.parse(readFileSync(file, "utf8"));
  if (report.error || !report.metadata?.vulnerabilities) throw new Error("Invalid audit report: " + file);
  const counts = report.metadata.vulnerabilities;
  if (["low", "moderate", "high", "critical"].some(level => counts[level] !== 0)) {
    throw new Error("Unresolved dependency findings: " + file + " " + JSON.stringify(counts));
  }
  console.log(file + ": zero reported dependency vulnerabilities");
}
if (process.argv.length < 3) throw new Error("At least one audit report is required");
