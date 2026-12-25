/** Checks every order of events in storage-model.ts. docs/STORAGE_INVARIANTS.md explains the results. */
import { describe as group, expect, it } from "vitest";
import { ALL_RULES, explore, start, type Limits, type Rules } from "./storage-model";

const WITHOUT_TEXT: Limits["kinds"] = ["create", "unlock", "restore", "import", "delete", "putBack", "dropMissing"];

group("with every rule in place, nothing goes wrong in any order of events", () => {
  const cases: [string, number, number, Limits][] = [
    ["one song, with overlapping work", 1, 1, { staleVault: true }],
    ["two songs, one operation at a time", 2, 1, { staleVault: true, overlap: false, kinds: WITHOUT_TEXT }],
    ["one song and two windows", 1, 2, { overlap: false, kinds: ["create", "unlock", "restore", "import", "delete", "edit"] }],
  ];
  if (process.env.MODEL_FULL) {
    cases.push(
      ["one song and two windows, with overlapping work", 1, 2, { staleVault: true, kinds: WITHOUT_TEXT }],
      ["two songs, with overlapping work", 2, 1, { kinds: WITHOUT_TEXT }],
    );
  }
  it.each(cases)("%s", (_, songs, windows, limits) => {
    const { states, events, complete, violations } = explore(start(songs, windows), ALL_RULES, limits);
    if (process.env.MODEL_FULL) console.log(`${states} states, ${events} events`);
    expect(Object.fromEntries(violations)).toEqual({});
    expect(complete).toBe(true);
    expect(states).toBeGreaterThan(10_000);
  }, 3_600_000);
});

group("the checks notice when a rule is missing", () => {
  const expected: Record<keyof Rules, string> = {
    keepPassphrase: "the vault was saved under a passphrase the person did not open it with",
    finishRestore: "an operation was reported as failed, but it had changed the saved vault",
    undoMessage: "a failed change stayed in memory",
    claim: "two windows have the vault open",
    checkSession: "a locked session saved the vault",
    saveBeforeDelete: "audio was removed that nobody deleted",
    keepUnlisted: "audio was removed that nobody deleted",
    setAsideOnRestore: "a save forgot the name of a song whose audio is stored",
    ignoreOldDeletes: "the next unlock would remove audio that nobody deleted",
    restoreEndsSession: "work begun in the vault before a restore was saved in the restored one",
    keepAudioOnceSaved: "audio was removed that nobody deleted",
  };
  it.each(Object.entries(expected))("%s", (rule, broken) => {
    const windows = rule === "claim" ? 2 : 1;
    const { violations } = explore(start(1, windows), { ...ALL_RULES, [rule]: false }, { staleVault: true, untilViolation: true });
    expect([...violations.keys()]).toContain(broken);
  }, 60_000);
});
