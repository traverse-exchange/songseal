import { StorageFullError } from "../idb";
import { formatStorage, MAX_VAULT_BACKUP_IMPORT_BYTES } from "./limits";

/** Kept free so the vault itself can always be saved again, even while the old copy still exists. */
export const VAULT_STORAGE_RESERVE_BYTES = 2 * MAX_VAULT_BACKUP_IMPORT_BYTES;

/**
 * Free space as the browser reports it, or null if it does not say. This is a hint: Chromium can
 * report far more than the disk really has, so a write that passes this check can still fail.
 */
export async function estimatedFreeBytes(): Promise<number | null> {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    if (!Number.isFinite(quota) || !Number.isFinite(usage)) return null;
    return Math.max(0, quota! - usage!);
  } catch {
    return null;
  }
}

/** Refuse a song before writing it when it would not leave room to save the vault. */
export async function assertDeviceHasRoomFor(bytes: number): Promise<void> {
  const free = await estimatedFreeBytes();
  if (free !== null && bytes + VAULT_STORAGE_RESERVE_BYTES > free) {
    throw new StorageFullError(
      `Not enough storage for this song. It needs ${formatStorage(bytes)} plus ${formatStorage(VAULT_STORAGE_RESERVE_BYTES)} kept free for your vault, and ${formatStorage(free)} is available. Delete songs to free space.`,
    );
  }
}

/** Ask the browser not to clear this app's data when the disk runs low. It may say no. */
export async function askToKeepStorage(): Promise<void> {
  try {
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    /* Not offered here. */
  }
}
