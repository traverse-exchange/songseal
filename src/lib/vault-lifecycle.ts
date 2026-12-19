import { VaultPersistNotCommittedError } from "./vault-persist-errors";
import { assertVaultSessionActive, currentVaultLockGeneration } from "./vault-session";

/** Monotonic slot — each `beginVaultLifecycle()` invalidates in-flight unlock/create/restore. */
let lifecycleSlot = 0;

export type VaultLifecycleTicket = {
  slot: number;
  vaultSession: number;
};

/** Single queue for restore, unlock, create, ordinary saves, and seal→IndexedDB commits. */
let vaultOperationChain: Promise<unknown> = Promise.resolve();

export function beginVaultLifecycle(): VaultLifecycleTicket {
  lifecycleSlot += 1;
  return {
    slot: lifecycleSlot,
    vaultSession: currentVaultLockGeneration(),
  };
}

export function assertVaultLifecycleMayApplyMemory(ticket: VaultLifecycleTicket): void {
  assertVaultSessionActive(ticket.vaultSession);
  if (ticket.slot !== lifecycleSlot) {
    throw new VaultPersistNotCommittedError(
      "A newer vault operation superseded this one; decrypted data was discarded.",
    );
  }
}

/** Gate UI unlock transitions (show unlocked chrome) after memory commit. */
export function assertVaultLifecycleUiTransition(ticket: VaultLifecycleTicket): void {
  assertVaultLifecycleMayApplyMemory(ticket);
}

/**
 * Serialize vault mutations and lifecycle operations so concurrent restore/unlock/save
 * cannot interleave decrypted memory snapshots with on-disk commits.
 */
export function runVaultOperationExclusive<T>(operation: () => Promise<T>): Promise<T> {
  const run = () => operation();
  const next = vaultOperationChain.then(run, run);
  vaultOperationChain = next.then(
    () => {},
    () => {},
  );
  return next as Promise<T>;
}

/** @alias runVaultOperationExclusive */
export const runVaultLifecycleExclusive = runVaultOperationExclusive;

/** @internal Test helper — wait until the vault operation queue is idle. */
export async function drainVaultOperationQueue(): Promise<void> {
  await vaultOperationChain;
}

/** @internal Test helper — current lifecycle slot. */
export function __test_currentVaultLifecycleSlot(): number {
  return lifecycleSlot;
}