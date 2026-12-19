import { describe, expect, it } from "vitest";
import { openVault, sealVault, vaultBlobLooksEncrypted, type VaultEntry } from "../src/lib/vault";

const entries: VaultEntry[] = [
  {
    id: "entry-1",
    label: "Pier drop",
    password: "violet-harbor-lantern-92",
    note: "Shared in person",
    createdAt: 1_700_000_000_000,
  },
];

describe("encrypted vault", () => {
  it("locks and unlocks entries with the master passphrase", async () => {
    const blob = await sealVault("master-passphrase-one", entries);
    expect(vaultBlobLooksEncrypted(blob, entries)).toBe(true);
    expect(JSON.stringify(blob)).not.toContain("violet-harbor-lantern-92");
    expect(JSON.stringify(blob)).not.toContain("Pier drop");

    const unlocked = await openVault("master-passphrase-one", blob);
    expect(unlocked).toEqual(entries);
  }, 30_000);

  it("rejects the wrong master passphrase", async () => {
    const blob = await sealVault("master-passphrase-one", entries);
    await expect(openVault("wrong-master", blob)).rejects.toThrow(
      /Could not unlock the vault/,
    );
  }, 30_000);

  it("round-trips an exported encrypted backup", async () => {
    const blob = await sealVault("backup-master", entries);
    const exported = JSON.parse(JSON.stringify(blob));
    const imported = await openVault("backup-master", exported);
    expect(imported[0]?.password).toBe("violet-harbor-lantern-92");
  }, 30_000);
});
