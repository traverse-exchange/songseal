import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
const require = createRequire(import.meta.url);

function removeOwnedDirectory(root: string) {
  const base = resolve(tmpdir());
  const owned = relative(base, resolve(root));
  if (!owned || owned.startsWith("..") || resolve(root) === base) throw new Error("Unsafe test cleanup");
  rmSync(root, { recursive: true, force: true });
}

describe("reviewed desktop packaging dependencies", () => {
  it("archives and reads the packaged application entry and nested resources", async () => {
    const asar = require("@electron/asar");
    const root = mkdtempSync(join(tmpdir(), "songseal-asar-test-"));
    try {
      const app = join(root, "app");
      mkdirSync(join(app, "assets"), { recursive: true });
      writeFileSync(join(app, "package.json"), JSON.stringify({ name: "songseal-test", main: "main.js" }));
      writeFileSync(join(app, "main.js"), "/* synthetic packaging fixture */");
      writeFileSync(join(app, "assets", "fixture.bin"), new Uint8Array([0, 127, 255]));
      const archive = join(root, "app.asar");
      await asar.createPackage(app, archive);
      expect(JSON.parse(asar.extractFile(archive, "package.json").toString()).main).toBe("main.js");
      expect([...asar.extractFile(archive, "assets/fixture.bin")]).toEqual([0, 127, 255]);
      expect(asar.statFile(archive, "main.js").size).toBeGreaterThan(0);
      asar.uncacheAll();
    } finally {
      removeOwnedDirectory(root);
    }
  });

  it("round-trips property lists through the desktop and mobile build tools", async () => {
    const root = mkdtempSync(join(tmpdir(), "songseal-plist-test-"));
    try {
      const { parsePlistFile, savePlistFile } = require("app-builder-lib/out/util/plist.js");
      const file = join(root, "Info.plist");
      const info = { CFBundleName: "Songseal", LSMinimumVersion: 12, NSSupportsSecureCoding: true };
      await savePlistFile(file, info);
      expect({ ...(await parsePlistFile(file)) }).toEqual(info);
      const consumers = ["app-builder-lib", "@electron/osx-sign", "@electron/universal", "native-run", "@capacitor/cli"];
      for (const consumer of consumers) {
        const plist = createRequire(require.resolve(consumer + "/package.json"))("plist");
        expect({ ...plist.parse(plist.build(info)) }, consumer).toEqual(info);
      }
      const simple = createRequire(require.resolve("xcode"))("simple-plist");
      expect({ ...simple.parse(simple.stringify(info)) }).toEqual(info);
    } finally {
      removeOwnedDirectory(root);
    }
  });

  it("supports tracked synchronous and asynchronous temporary-directory cleanup", async () => {
    const temp = require("../vendor/temp/lib/temp.js").track();
    const root = mkdtempSync(join(tmpdir(), "songseal-temp-test-"));
    try {
      const first = temp.mkdirSync({ dir: root, prefix: "sync-" });
      writeFileSync(join(first, "fixture"), "synthetic data");
      temp.cleanupSync();
      expect(existsSync(first)).toBe(false);
      const second = await temp.mkdir({ dir: root, prefix: "async-" });
      mkdirSync(join(second, "nested"));
      writeFileSync(join(second, "nested", "fixture"), "synthetic data");
      await temp.cleanup();
      expect(existsSync(second)).toBe(false);
      expect(existsSync(root)).toBe(true);
      expect(readFileSync(join("vendor", "temp", "LICENSE"), "utf8")).toContain("Bruce Williams");
    } finally {
      temp.cleanupSync();
      temp.track(false);
      removeOwnedDirectory(root);
    }
  });
});
