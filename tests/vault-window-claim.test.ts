/** @vitest-environment happy-dom */
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Just enough of the Web Locks API: one holder per name, `ifAvailable` only. */
function fakeLocks() {
  const held = new Set<string>();
  return {
    async request(name: string, _options: unknown, callback: (lock: object | null) => unknown) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}

/** Fresh module state stands in for a separate window; the locks are shared like a browser's. */
async function openWindow() {
  vi.resetModules();
  return {
    ...(await import("../src/lib/vault-window-claim")),
    ...(await import("../src/lib/vault-lifecycle")),
  };
}

beforeEach(() => {
  Object.defineProperty(navigator, "locks", { value: fakeLocks(), configurable: true });
});

describe("one window holds the vault at a time", () => {
  it("refuses a second window until the first one locks", async () => {
    const first = await openWindow();
    const second = await openWindow();
    await first.claimVaultForThisWindow();
    await expect(second.claimVaultForThisWindow()).rejects.toThrow("open in another Songseal window");
    await first.releaseVaultClaim();
    await second.claimVaultForThisWindow();
    await expect(first.claimVaultForThisWindow()).rejects.toThrow("open in another Songseal window");
  });

  it("does not let go while a save is still running", async () => {
    const first = await openWindow();
    const second = await openWindow();
    await first.claimVaultForThisWindow();
    let finishSave = (): void => {};
    void first.runVaultOperationExclusive(() => new Promise<void>((done) => (finishSave = done)));
    const released = first.releaseVaultClaim();
    await expect(second.claimVaultForThisWindow()).rejects.toThrow("open in another Songseal window");
    finishSave();
    await released;
    await second.claimVaultForThisWindow();
  });

  it("lets the same window lock and unlock straight away, or press unlock twice", async () => {
    const only = await openWindow();
    await Promise.all([only.claimVaultForThisWindow(), only.claimVaultForThisWindow()]);
    const released = only.releaseVaultClaim();
    await only.claimVaultForThisWindow();
    await released;
    const other = await openWindow();
    await expect(other.claimVaultForThisWindow()).rejects.toThrow("open in another Songseal window");
    await only.releaseVaultClaim();
    await only.claimVaultForThisWindow();
  });

  it("keeps the claim when an earlier, discarded attempt fails late", async () => {
    const first = await openWindow();
    const second = await openWindow();
    const discarded = first.nextVaultClaim();
    await Promise.all([first.claimVaultForThisWindow(), first.claimVaultForThisWindow()]);
    await first.releaseVaultClaim(discarded);
    await expect(second.claimVaultForThisWindow()).rejects.toThrow("open in another Songseal window");
  });

  it("does not open the vault when the browser cannot guarantee this", async () => {
    Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
    const only = await openWindow();
    await expect(only.claimVaultForThisWindow()).rejects.toThrow("too old");
  });
});
