/** localStorage key for the guided first-run card. */
export const FIRST_RUN_DISMISSED_KEY = "songseal-first-run-dismissed";

export function isFirstRunDismissed(storage: Storage = localStorage): boolean {
  try {
    return storage.getItem(FIRST_RUN_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissFirstRun(storage: Storage = localStorage): void {
  try {
    storage.setItem(FIRST_RUN_DISMISSED_KEY, "1");
  } catch {
    // ignore quota / private mode
  }
}

export function clearFirstRunDismissal(storage: Storage = localStorage): void {
  try {
    storage.removeItem(FIRST_RUN_DISMISSED_KEY);
  } catch {
    // ignore
  }
}

export function shouldShowFirstRun(storage: Storage = localStorage): boolean {
  return !isFirstRunDismissed(storage);
}