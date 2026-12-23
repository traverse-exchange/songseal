// Lists the libraries that Gradle puts in the Android app, from the output of
//   ./gradlew -q :app:dependencies --configuration releaseRuntimeClasspath
// With --check, fails if the committed list, which the licence notices use, is out of date.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LIBRARIES_FILE = "android/shipped-libraries.txt";

export function parseLibraries(tree) {
  const found = new Set();
  for (const line of tree.split("\n")) {
    // (c) marks a version rule and (n) an unresolved entry. Neither puts a library in the app.
    if (!/^[| ]*[+\\]--- /.test(line) || /\((c|n)\)\s*$/.test(line)) continue;
    const [asked, chosen] = line.replace(/^[| ]*[+\\]--- /, "").replace(/\s*\(\*\)\s*$/, "").split(" -> ");
    if (asked.startsWith("project ") || chosen?.startsWith("project ")) continue;
    const [group, name, version] = asked.replace(/[{}]/g, "").split(":");
    if (!chosen) found.add(`${group}:${name}:${version}`);
    else found.add(chosen.includes(":") ? chosen.trim() : `${group}:${name}:${chosen.trim()}`);
  }
  return [...found].sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const libraries = parseLibraries(readFileSync(0, "utf8"));
  console.log(libraries.join("\n"));
  if (libraries.length === 0) throw new Error("No libraries found in the Gradle output");
  if (process.argv.includes("--check") && libraries.join("\n") !== readFileSync(LIBRARIES_FILE, "utf8").trim()) {
    throw new Error(`${LIBRARIES_FILE} is out of date. Replace it with the list above, then run npm run notices.`);
  }
}
