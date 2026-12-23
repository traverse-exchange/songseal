import { vi } from "vitest";
import type * as cryptoModule from "../../src/lib/crypto";

/**
 * Stands in for the slow password step, so that hundreds of vaults can be sealed and opened.
 * It still gives a different key for each password, salt and cost, and records the cost it was asked for.
 */
export const deriveBitsFromPassword = vi.fn<typeof cryptoModule.deriveBitsFromPassword>(async (password, salt, bitLength, iterations) => {
  const input = new TextEncoder().encode(JSON.stringify([password, [...salt], iterations]));
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input)).slice(0, bitLength / 8);
});
