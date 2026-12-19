import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatLockCountdown,
  InactivityLockTimer,
  parseVaultLockTimeout,
} from "../src/lib/vault-lock";
import { clearVaultEntries, type VaultEntry } from "../src/lib/vault";

describe("vault auto-lock timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires after the configured inactivity period", () => {
    const onExpire = vi.fn();
    const timer = new InactivityLockTimer(60_000, onExpire);
    timer.bump(0);
    vi.advanceTimersByTime(59_999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("resets on bump", () => {
    const onExpire = vi.fn();
    const timer = new InactivityLockTimer(60_000, onExpire);
    timer.bump(0);
    vi.advanceTimersByTime(30_000);
    timer.bump(30_000);
    vi.advanceTimersByTime(59_999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalled();
  });

  it("does not schedule when timeout is never", () => {
    const onExpire = vi.fn();
    const timer = new InactivityLockTimer(0, onExpire);
    timer.bump();
    vi.advanceTimersByTime(60_000 * 60);
    expect(onExpire).not.toHaveBeenCalled();
    expect(timer.remainingMs()).toBe(0);
  });

  it("formats countdown labels", () => {
    expect(formatLockCountdown(125_000)).toBe("Locks in 2:05");
    expect(formatLockCountdown(4_200)).toBe("Locks in 5s");
    expect(formatLockCountdown(0)).toBe("");
  });

  it("parses stored timeout strings", () => {
    expect(parseVaultLockTimeout("900000")).toBe(900_000);
    expect(parseVaultLockTimeout(null)).toBe(300_000);
  });
});

describe("vault memory clearing", () => {
  it("clears decrypted entry fields", () => {
    const entries: VaultEntry[] = [
      {
        id: "a",
        label: "Label",
        password: "secret",
        note: "note",
        createdAt: 1,
      },
    ];
    clearVaultEntries(entries);
    expect(entries).toHaveLength(0);
  });
});