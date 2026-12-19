import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ANDROID_MANIFEST = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../android/app/src/main/AndroidManifest.xml",
);

describe("Android backup restrictions", () => {
  it('sets allowBackup="false" and disables full backup content', () => {
    const xml = readFileSync(ANDROID_MANIFEST, "utf8");
    expect(xml).toMatch(/android:allowBackup="false"/);
    expect(xml).toMatch(/android:fullBackupContent="false"/);
    expect(xml).toMatch(/android:dataExtractionRules="@xml\/data_extraction_rules"/);
  });
});