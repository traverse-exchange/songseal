import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUNDLED_PACKAGES, NOTICES_FILE, renderNotices } from "../scripts/generate-notices.mjs";

function sources(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter(file => /\.(ts|css)$/.test(file))
    .map(file => readFileSync(join(directory, file), "utf8"));
}

describe("third-party notices", () => {
  it("match the installed packages", () => {
    expect(readFileSync(NOTICES_FILE, "utf8").replace(/\r\n/g, "\n")).toBe(renderNotices());
  });

  it("cover every package the app imports", () => {
    const imported = new Set<string>();
    for (const text of [...sources("src"), ...sources("electron")]) {
      for (const match of text.matchAll(/(?:from|import|import\(|require\()\s*["']((?:@[\w.-]+\/)?[\w-][\w.-]*)/g)) imported.add(match[1]);
    }
    imported.delete("electron");
    const packages = [...imported].filter(name => !name.startsWith("node"));
    expect(packages).toContain("@fontsource/outfit");
    for (const name of packages) expect(BUNDLED_PACKAGES).toContain(name);
  });

  it("leaves unused node_modules out of the desktop app", () => {
    const { build } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(build.files).toContain("!**/node_modules/**");
  });
});
