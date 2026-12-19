import { VaultPersistNotCommittedError } from "./vault-persist-errors";
import { assertVaultSessionActive, currentVaultLockGeneration } from "./vault-session";

/** Monotonic slot — each `beginVaultLifecycle()` invalidates in-flight unlock/create/restore. */
let lifecycleSlot = 0;

export type VaultLifecycleTicket = {
  slot: number;
  vaultSession: number;
};

let lifecycleMutex: Promise<void> = Promise.resolve();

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
 * Serialize unlock, create, restore, and related persistence so concurrent actions
 * cannot interleave decrypted memory commits.
 */
export function runVaultLifecycleExclusive<T>(operation: () => Promise<T>): Promise<T> {
  const run = () => operation();
  const next = lifecycleMutex.then(run, run);
  lifecycleMutex = next.then(
    () => {},
    () => {},
  );
  return next;
}

/** @internal Test helper — current lifecycle slot. */
export function __test_currentVaultLifecycleSlot(): number {
  return lifecycleSlot;
}