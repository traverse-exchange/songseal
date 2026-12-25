// Asks this system whether each installer for it is signed, and by whom.
// Usage: node scripts/record-signatures.mjs INSTALLERS OUTPUT_FILE   (on Windows or a Mac)
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [installers, output] = process.argv.slice(2);
const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8" });

function windows(file) {
  const script = "$s = Get-AuthenticodeSignature -LiteralPath $env:INSTALLER; @{status = \"$($s.Status)\"; signer = $s.SignerCertificate.Subject} | ConvertTo-Json";
  const { status, signer } = JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8", env: { ...process.env, INSTALLER: file } }));
  if (status === "NotSigned") return { signature: "unsigned", signer: null };
  return { signature: status === "Valid" ? "signed" : "invalid", signer };
}

function app(file) {
  const passes = (command, ...args) => {
    const result = spawnSync(command, [...args, file], { encoding: "utf8" });
    if (result.status !== 0) console.log(`${command}: ${result.stderr.trim()}`);
    return result.status === 0;
  };
  // codesign describes the app on its error stream.
  const team = /^TeamIdentifier=(.+)$/m.exec(spawnSync("codesign", ["--display", "--verbose=2", file], { encoding: "utf8" }).stderr)?.[1];
  // Without a certificate, the app has only a checksum that anyone can make.
  if (!team || team === "not set") return { signature: "unsigned", signer: null };
  const good = [
    passes("codesign", "--verify", "--deep", "--strict"),
    passes("xcrun", "stapler", "validate"),
    passes("spctl", "--assess", "--type", "execute"),
  ].every(Boolean);
  return { signature: good ? "signed" : "invalid", signer: `Apple team ${team}` };
}

function mac(file) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "signature-"));
  if (file.endsWith(".zip")) {
    run("ditto", "-x", "-k", file, directory);
    return app(path.join(directory, "Songseal.app"));
  }
  run("hdiutil", "attach", file, "-nobrowse", "-readonly", "-mountpoint", directory);
  try {
    return app(path.join(directory, "Songseal.app"));
  } finally {
    run("hdiutil", "detach", directory);
  }
}

const [pattern, inspect] = { win32: [/\.exe$/, windows], darwin: [/\.(dmg|zip)$/, mac] }[process.platform];
const rows = fs.readdirSync(installers).filter((name) => pattern.test(name)).sort().map((name) => {
  const file = path.resolve(installers, name);
  return { name, sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex"), ...inspect(file) };
});
if (rows.length === 0) throw new Error("No installers for this system");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(rows, null, 2) + "\n");
console.log(JSON.stringify(rows, null, 2));
