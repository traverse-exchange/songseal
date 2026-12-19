import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGE_JSON = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../package.json",
);

describe("Electron release line", () => {
  it("pins a supported Electron 45.x major (not EOL 37.x)", () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as {
      devDependencies: { electron: string };
    };
    const range = pkg.devDependencies.electron;
    expect(range).toMatch(/\^45\./);
    expect(range).not.toMatch(/37/);
  });
});