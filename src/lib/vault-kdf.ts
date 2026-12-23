import { base64ToBytes } from "./bytes";
import { IV_BYTES, SALT_BYTES } from "./crypto";
import type { VaultBlob } from "./vault";

/** Bounds for vault backup KDF (checked before any PBKDF2 work). */
export const MIN_VAULT_PBKDF2_ITERATIONS = 100_000;
export const MAX_VAULT_PBKDF2_ITERATIONS = 2_000_000;

/** AES-GCM auth tag size — minimum ciphertext length for any sealed vault payload. */
export const MIN_VAULT_CIPHERTEXT_BYTES = 16;

export function assertVaultKdfIterations(iterations: unknown): asserts iterations is number {
  if (
    typeof iterations !== "number" ||
    !Number.isFinite(iterations) ||
    !Number.isInteger(iterations) ||
    iterations < MIN_VAULT_PBKDF2_ITERATIONS ||
    iterations > MAX_VAULT_PBKDF2_ITERATIONS
  ) {
    throw new Error("This vault backup uses unsupported KDF parameters.");
  }
}

function decodeVaultBase64Field(
  value: unknown,
  fieldName: string,
): Uint8Array {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`This vault backup has an invalid ${fieldName}.`);
  }
  try {
    return base64ToBytes(value);
  } catch {
    throw new Error(`This vault backup has an invalid ${fieldName}.`);
  }
}

export interface ValidatedVaultCryptoFields {
  salt: Uint8Array;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  iterations: number;
}

/** Validate vault envelope and decode crypto fields before PBKDF2 or AES-GCM. */
export function validateVaultBlobEnvelope(blob: VaultBlob): ValidatedVaultCryptoFields {
  if (blob?.v !== 1 || blob.kdf !== "PBKDF2-SHA256") {
    throw new Error("This vault backup uses an unsupported format.");
  }
  assertVaultKdfIterations(blob.iterations);
  const salt = decodeVaultBase64Field(blob.salt, "salt");
  const iv = decodeVaultBase64Field(blob.iv, "iv");
  const ciphertext = decodeVaultBase64Field(blob.ciphertext, "ciphertext");
  if (salt.length !== SALT_BYTES) {
    throw new Error("This vault backup has an invalid salt.");
  }
  if (iv.length !== IV_BYTES) {
    throw new Error("This vault backup has an invalid IV.");
  }
  if (ciphertext.length < MIN_VAULT_CIPHERTEXT_BYTES) {
    throw new Error("This vault backup has an invalid ciphertext.");
  }
  return { salt, iv, ciphertext, iterations: blob.iterations };
}

/** @deprecated Use {@link validateVaultBlobEnvelope}; kept for existing call sites. */
export function assertVaultBlobKdfParameters(blob: VaultBlob): void {
  validateVaultBlobEnvelope(blob);
}