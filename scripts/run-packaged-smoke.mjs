import { existsSync } from "node:fs";
import path from "node:path";
const targets = {
  win32: "release/win-unpacked/Songseal.exe",
  linux: "release/linux-unpacked/songseal",
  darwin: process.arch === "arm64" ? "release/mac-arm64/Songseal.app/Contents/MacOS/Songseal" : "release/mac/Songseal.app/Contents/MacOS/Songseal",
};
const target = process.env.SONGSEAL_PACKAGED_EXECUTABLE || targets[process.platform];
if (!target || !existsSync(target)) throw new Error("Packaged application not found: " + target);
process.env.SONGSEAL_PACKAGED_EXECUTABLE = path.resolve(target);
if (!process.argv.includes("--desktop")) process.argv.push("--desktop");
await import("./runtime-smoke.mjs");
