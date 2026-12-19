import type { VaultBlob } from "./vault";

/** Bounds for vault backup KDF (checked before any PBKDF2 work). */
export const MIN_VAULT_PBKDF2_ITERATIONS = 100_000;
export const MAX_VAULT_PBKDF2_ITERATIONS = 2_000_000;

export function assertVaultBlobKdfParameters(blob: VaultBlob): void {
  if (blob.v !== 1 || blob.kdf !== "PBKDF2-SHA256") {
    throw new Error("This vault backup uses an unsupported format.");
  }
  const iterations = blob.iterations;
  if (
    !Number.isFinite(iterations) ||
    !Number.isInteger(iterations) ||
    iterations < MIN_VAULT_PBKDF2_ITERATIONS ||
    iterations > MAX_VAULT_PBKDF2_ITERATIONS
  ) {
    throw new Error("This vault backup uses unsupported KDF parameters.");
  }
}