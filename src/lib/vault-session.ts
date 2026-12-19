/**
 * Monotonic generation incremented on every vault lock. Async crypto/UI work captures
 * the generation at start and must not apply results after it changes.
 */
let lockGeneration = 0;

export function currentVaultLockGeneration(): number {
  return lockGeneration;
}

export function bumpVaultLockGeneration(): number {
  lockGeneration += 1;
  return lockGeneration;
}

export function assertVaultSessionActive(capturedGeneration: number): void {
  if (capturedGeneration !== lockGeneration) {
    throw new DOMException("Vault session ended.", "AbortError");
  }
}

export function assertVaultGenerationUnchanged(expectedGeneration: number): void {
  if (expectedGeneration !== lockGeneration) {
    throw new DOMException("Vault session ended.", "AbortError");
  }
}

export class VaultSessionEndedError extends DOMException {
  constructor(message = "Vault session ended.") {
    super(message, "AbortError");
  }
}