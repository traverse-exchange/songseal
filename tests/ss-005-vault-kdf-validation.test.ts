import { describe, expect, it, vi } from "vitest";
import * as cryptoModule from "../src/lib/crypto";
import {
  assertVaultKdfIterations,
  validateVaultBlobEnvelope,
} from "../src/lib/vault-kdf";
import { openVault, sealVault, type VaultBlob } from "../src/lib/vault";
import { vaultPayloadFromEntries, type VaultEntry } from "../src/lib/vault-payload";

const entries: VaultEntry[] = [
  {
    id: "e1",
    label: "Test",
    password: "secret-pass",
    note: "",
    createdAt: 1,
  },
];

function expectNoKdfBefore(fn: () => void): void {
  const deriveSpy = vi.spyOn(cryptoModule, "deriveBitsFromPassword");
  try {
    fn();
  } catch {
    /* expected */
  }
  expect(deriveSpy).not.toHaveBeenCalled();
  deriveSpy.mockRestore();
}

async function expectNoKdfBeforeAsync(fn: () => Promise<unknown>): Promise<void> {
  const deriveSpy = vi.spyOn(cryptoModule, "deriveBitsFromPassword");
  await expect(fn()).rejects.toThrow();
  expect(deriveSpy).not.toHaveBeenCalled();
  deriveSpy.mockRestore();
}

describe("SS-005 vault KDF parameter and envelope validation", () => {
  it("unlocks a legitimate vault blob", async () => {
    const blob = await sealVault("master-pass", vaultPayloadFromEntries(entries));
    const unlocked = await openVault("master-pass", blob);
    expect(unlocked.entries[0]?.password).toBe("secret-pass");
  }, 30_000);

  const badIterations: { label: string; iterations: unknown }[] = [
    { label: "below minimum", iterations: 1_000 },
    { label: "DoS-scale maximum", iterations: 100_000_000 },
    { label: "zero", iterations: 0 },
    { label: "negative", iterations: -1 },
    { label: "float", iterations: 600_000.5 },
    { label: "NaN", iterations: Number.NaN },
    { label: "non-number string", iterations: "600000" },
  ];

  it.each(badIterations)("rejects $label iterations before PBKDF2", ({ iterations }) => {
    expectNoKdfBefore(() => assertVaultKdfIterations(iterations));
  });

  it.each(badIterations)(
    "rejects $label iterations on openVault before deriveBitsFromPassword",
    async ({ iterations }) => {
      const blob = await sealVault("master-pass", vaultPayloadFromEntries(entries));
      const tampered = { ...blob, iterations } as VaultBlob;
      await expectNoKdfBeforeAsync(() => openVault("master-pass", tampered));
    },
    30_000,
  );

  it("rejects wrong-length salt before KDF", async () => {
    const blob = await sealVault("master-pass", vaultPayloadFromEntries(entries));
    const tampered = { ...blob, salt: btoa(String.fromCharCode(...new Uint8Array(8))) };
    await expectNoKdfBeforeAsync(() => openVault("master-pass", tampered));
  }, 30_000);

  it("rejects wrong-length IV before KDF", async () => {
    const blob = await sealVault("master-pass", vaultPayloadFromEntries(entries));
    const tampered = { ...blob, iv: btoa(String.fromCharCode(...new Uint8Array(8))) };
    await expectNoKdfBeforeAsync(() => openVault("master-pass", tampered));
  }, 30_000);

  it("rejects too-short ciphertext before KDF", async () => {
    const blob = await sealVault("master-pass", vaultPayloadFromEntries(entries));
    const tampered = { ...blob, ciphertext: btoa(String.fromCharCode(0, 1)) };
    await expectNoKdfBeforeAsync(() => openVault("master-pass", tampered));
  }, 30_000);

  it("rejects malformed base64 salt before KDF", () => {
    const blob: VaultBlob = {
      v: 1,
      kdf: "PBKDF2-SHA256",
      iterations: 600_000,
      salt: "!!!not-base64!!!",
      iv: "aaaaaaaaaaaaaaaa",
      ciphertext: "bbbbbbbbbbbbbbbbbbbbbbbb",
    };
    expectNoKdfBefore(() => validateVaultBlobEnvelope(blob));
  });
});