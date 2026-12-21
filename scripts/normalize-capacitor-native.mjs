import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
export function normalizeCordova(source) {
  for (const name of ["SUB-PROJECT DEPENDENCIES", "PLUGIN GRADLE EXTENSIONS"]) {
    if (!new RegExp("// " + name + " START\\s*// " + name + " END").test(source)) throw new Error("Nonempty Cordova integration: " + name);
  }
  const old = "for (def func : cdvPluginPostBuildExtras) {";
  const replacement = "for (def func : (project.ext.has('cdvPluginPostBuildExtras') ? cdvPluginPostBuildExtras : [])) {";
  if (source.includes(replacement) && !source.includes(old)) return source;
  if (source.split(old).length !== 2) throw new Error("Unexpected Cordova template");
  return source.replace(old, replacement);
}
export function normalizeNative(platform) {
  if (platform === "android") {
    const plugins = readdirSync("node_modules", {recursive:true}).filter(p => p.split(/[\\/]/).at(-1) === "plugin.xml");
    if (plugins.length) throw new Error("Cordova plugin review required");
    const gradle = "android/capacitor-cordova-android-plugins/build.gradle";
    writeFileSync(gradle, normalizeCordova(readFileSync(gradle, "utf8")));
  } else if (platform === "ios") {
    const swift = "ios/App/CapApp-SPM/Package.swift";
    const source = readFileSync(swift, "utf8");
    if (!/\.iOS\(\.v1[56]\)/.test(source)) throw new Error("Unexpected iOS target");
    writeFileSync(swift, source.replace(".iOS(.v15)", ".iOS(.v16)"));
  } else throw new Error("Unknown native platform");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const platform = process.argv[2] || "all";
  for (const item of platform === "all" ? ["android", "ios"] : [platform]) normalizeNative(item);
}
