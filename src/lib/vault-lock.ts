export type VaultLockTimeoutMs = 60_000 | 300_000 | 900_000 | 0;

export const VAULT_LOCK_TIMEOUT_MS: Record<"1m" | "5m" | "15m" | "never", VaultLockTimeoutMs> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  never: 0,
};

export const VAULT_LOCK_STORAGE_KEY = "songseal-vault-lock-timeout";
export const VAULT_LOCK_ON_HIDDEN_KEY = "songseal-vault-lock-on-hidden";

const DEFAULT_TIMEOUT: VaultLockTimeoutMs = 300_000;

export function parseVaultLockTimeout(value: string | null): VaultLockTimeoutMs {
  if (value === "60000") return 60_000;
  if (value === "300000") return 300_000;
  if (value === "900000") return 900_000;
  if (value === "0") return 0;
  return DEFAULT_TIMEOUT;
}

export function readVaultLockTimeoutMs(): VaultLockTimeoutMs {
  try {
    return parseVaultLockTimeout(localStorage.getItem(VAULT_LOCK_STORAGE_KEY));
  } catch {
    return DEFAULT_TIMEOUT;
  }
}

export class LocalPreferenceStorageError extends Error {
  constructor(message = "Could not save preference (browser storage may be full or blocked).") {
    super(message);
    this.name = "LocalPreferenceStorageError";
  }
}

function writeLocalPreference(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    throw new LocalPreferenceStorageError();
  }
}

export function writeVaultLockTimeoutMs(timeout: VaultLockTimeoutMs): void {
  writeLocalPreference(VAULT_LOCK_STORAGE_KEY, String(timeout));
}

export function readVaultLockOnHidden(): boolean {
  try {
    const raw = localStorage.getItem(VAULT_LOCK_ON_HIDDEN_KEY);
    if (raw === null) return true;
    return raw === "1";
  } catch {
    return true;
  }
}

export function writeVaultLockOnHidden(enabled: boolean): void {
  writeLocalPreference(VAULT_LOCK_ON_HIDDEN_KEY, enabled ? "1" : "0");
}

export class InactivityLockTimer {
  private deadline = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private timeoutMs: VaultLockTimeoutMs,
    private readonly onExpire: () => void,
  ) {}

  setTimeoutMs(timeoutMs: VaultLockTimeoutMs): void {
    this.timeoutMs = timeoutMs;
    if (this.deadline > 0) {
      this.bump();
    }
  }

  bump(now = Date.now()): void {
    this.clearTimer();
    if (this.timeoutMs <= 0) {
      this.deadline = 0;
      return;
    }
    this.deadline = now + this.timeoutMs;
    this.timer = setTimeout(() => {
      this.deadline = 0;
      this.timer = null;
      this.onExpire();
    }, this.timeoutMs);
  }

  stop(): void {
    this.clearTimer();
    this.deadline = 0;
  }

  remainingMs(now = Date.now()): number {
    if (this.timeoutMs <= 0 || this.deadline <= 0) return 0;
    return Math.max(0, this.deadline - now);
  }

  isActive(): boolean {
    return this.timeoutMs > 0 && this.deadline > 0;
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

export function formatLockCountdown(remainingMs: number): string {
  if (remainingMs <= 0) return "";
  const totalSec = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins > 0) {
    return `Locks in ${mins}:${secs.toString().padStart(2, "0")}`;
  }
  return `Locks in ${secs}s`;
}