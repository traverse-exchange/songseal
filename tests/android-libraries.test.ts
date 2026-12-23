import { describe, expect, it } from "vitest";
import { parseLibraries } from "../scripts/android-libraries.mjs";

describe("listing the libraries in the Android app", () => {
  it("takes the chosen versions and skips projects, rules and unresolved entries", () => {
    const tree = `
releaseRuntimeClasspath - Runtime classpath of /release.
+--- androidx.appcompat:appcompat:1.7.1
|    +--- androidx.annotation:annotation:1.3.0 -> 1.9.1
|    |    \\--- org.jetbrains.kotlin:kotlin-stdlib:2.2.0 (*)
|    +--- androidx.core:core:{strictly 1.17.0} -> 1.17.0 (c)
|    \\--- old.group:thing:1.0 -> new.group:thing:2.0
+--- project :capacitor-android
|    \\--- androidx.core:core -> 1.17.0
\\--- missing:library:1.0 (n)
`;
    expect(parseLibraries(tree)).toEqual([
      "androidx.annotation:annotation:1.9.1",
      "androidx.appcompat:appcompat:1.7.1",
      "androidx.core:core:1.17.0",
      "new.group:thing:2.0",
      "org.jetbrains.kotlin:kotlin-stdlib:2.2.0",
    ]);
  });
});
