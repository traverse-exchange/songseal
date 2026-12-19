import { describe, expect, it, vi } from "vitest";
import {
  clearFirstRunDismissal,
  dismissFirstRun,
  FIRST_RUN_DISMISSED_KEY,
  isFirstRunDismissed,
  shouldShowFirstRun,
} from "../src/lib/onboarding";

function mockStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("onboarding preferences", () => {
  it("shows first-run until dismissed", () => {
    const storage = mockStorage();
    expect(shouldShowFirstRun(storage)).toBe(true);
    dismissFirstRun(storage);
    expect(isFirstRunDismissed(storage)).toBe(true);
    expect(shouldShowFirstRun(storage)).toBe(false);
    expect(storage.getItem(FIRST_RUN_DISMISSED_KEY)).toBe("1");
  });

  it("can reset dismissal", () => {
    const storage = mockStorage();
    dismissFirstRun(storage);
    clearFirstRunDismissal(storage);
    expect(shouldShowFirstRun(storage)).toBe(true);
  });

  it("treats storage errors as not dismissed", () => {
    const storage = mockStorage();
    vi.spyOn(storage, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(isFirstRunDismissed(storage)).toBe(false);
    expect(shouldShowFirstRun(storage)).toBe(true);
  });
});