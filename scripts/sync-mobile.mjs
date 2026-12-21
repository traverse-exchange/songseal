import { execFileSync } from "node:child_process";
import { normalizeNative } from "./normalize-capacitor-native.mjs";
const requested = process.argv[2] || (process.platform === "darwin" ? "all" : "android");
if (!["android", "ios", "all"].includes(requested)) throw new Error("Choose android, ios, or all");
const platforms = requested === "all" ? ["android", "ios"] : [requested];
for (const platform of platforms) {
  execFileSync(process.execPath, ["node_modules/@capacitor/cli/bin/capacitor", "sync", platform], {stdio:"inherit"});
  normalizeNative(platform);
}
