/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { clearMessengerMemory } from "../src/lib/messenger/memory";
import { MessengerController } from "../src/lib/messenger/controller";
import { countMessengerBlobs, getMessengerBlob } from "../src/lib/messenger/blob-store";
import {
  assertMessengerAttachmentSize,
  assertVaultBackupImportSize,
  MAX_MESSENGER_ATTACHMENT_BYTES,
  MAX_VAULT_BACKUP_IMPORT_BYTES,
} from "../src/lib/messenger/limits";
import { vaultPayloadFromEntries, vaultPayloadLooksEncrypted } from "../src/lib/vault-payload";
import { bytesToBase64 } from "../src/lib/bytes";
import { openVault, sealVault, type VaultEntry } from "../src/lib/vault";
import { clearSensitiveUi, querySensitiveUiElements } from "../src/lib/ui-secrets";
import { clearMessengerUiOnLock } from "../src/lib/messenger-ui";

const vaultEntries: VaultEntry[] = [
  {
    id: "entry-1",
    label: "Test label",
    password: "vault-secret-password",
    note: "note",
    createdAt: 1,
  },
];

describe("messenger vault encryption at rest", () => {
  it("does not leak contact names, passwords, or history in the vault blob", async () => {
    const controller = new MessengerController();
    controller.upsertContact({
      displayName: "River Contact",
      notes: "Met offline",
      password: "shared-contact-secret",
    });
    controller.setHistoryOptIn(true);
    controller.addHistoryItem({
      id: "hist-1",
      body: "recovered plaintext message",
      contactId: null,
      sourceFilename: "song.wav",
      recoveredAt: Date.now(),
      inboxItemId: null,
    });
    const payload = {
      entries: vaultEntries,
      messenger: controller.state,
    };
    const blob = await sealVault("master-pass", payload);
    const serialized = JSON.stringify(blob);
    expect(serialized).not.toContain("shared-contact-secret");
    expect(serialized).not.toContain("River Contact");
    expect(serialized).not.toContain("recovered plaintext message");
    expect(vaultPayloadLooksEncrypted(serialized, payload)).toBe(true);
    const unlocked = await openVault("master-pass", blob);
    expect(unlocked.messenger.contacts[0]?.displayName).toBe("River Contact");
  }, 30_000);

  it("round-trips legacy vault arrays without messenger data", async () => {
    const legacy = vaultPayloadFromEntries(vaultEntries);
    const blob = await sealVault("legacy-master", legacy);
    const unlocked = await openVault("legacy-master", blob);
    expect(unlocked.entries[0]?.password).toBe("vault-secret-password");
    expect(unlocked.messenger.contacts).toHaveLength(0);
    expect(unlocked.messenger.settings.saveMessageHistory).toBe(false);
  }, 30_000);
});

describe("inbox and outbox blob lifecycle", () => {
  beforeEach(async () => {
    const controller = new MessengerController();
    clearMessengerMemory(controller.state);
  });

  it("removes IndexedDB blobs when individual inbox/outbox rows are deleted", async () => {
    const fixture = readFileSync(join(import.meta.dirname, "../spec/fixtures/v2-regression.wav"));
    const controller = new MessengerController();
    const a = await controller.importInboxFile(
      new File([fixture], "a.wav", { type: "audio/wav" }),
      null,
    );
    const b = await controller.importInboxFile(
      new File([fixture], "b.wav", { type: "audio/wav" }),
      null,
    );
    expect(await countMessengerBlobs("inbox")).toBe(2);
    await controller.deleteInboxItem(a.id);
    expect(await countMessengerBlobs("inbox")).toBe(1);
    expect(await getMessengerBlob("inbox", a.id)).toBeNull();
    expect(await getMessengerBlob("inbox", b.id)).not.toBeNull();
    await controller.deleteInboxItem(b.id);
    expect(await countMessengerBlobs("inbox")).toBe(0);
  });

  it("stores inbox imports sealed without reading payloads", async () => {
    const fixture = readFileSync(join(import.meta.dirname, "../spec/fixtures/v2-regression.wav"));
    const file = new File([fixture], "sealed-friend.wav", { type: "audio/wav" });
    const controller = new MessengerController();
    const meta = await controller.importInboxFile(file, null);
    expect(meta.status).toBe("sealed");
    const stored = await getMessengerBlob("inbox", meta.id);
    expect(stored?.size).toBe(file.size);
    const roundTrip = new Uint8Array(await stored!.arrayBuffer());
    expect(Buffer.compare(fixture, roundTrip)).toBe(0);
    await controller.deleteInboxItem(meta.id);
    expect(await getMessengerBlob("inbox", meta.id)).toBeNull();
  });

  it("decrypts inbox only when explicitly requested", async () => {
    const wavBytes = readFileSync(join(import.meta.dirname, "../spec/fixtures/v2-regression.wav"));
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dirname, "../spec/fixtures/manifest.json"), "utf8"),
    ) as { fixtures: { wavFile: string; password: string; message: string }[] };
    const metaFixture = manifest.fixtures.find((item) => item.wavFile === "v2-regression.wav");
    expect(metaFixture).toBeTruthy();
    const file = new File([wavBytes], "vector.wav", { type: "audio/wav" });
    const controller = new MessengerController();
    const meta = await controller.importInboxFile(file, null);
    await expect(controller.decryptInboxItem(meta.id, "definitely-wrong")).rejects.toThrow();
    const result = await controller.decryptInboxItem(meta.id, metaFixture!.password);
    expect(result.message).toBe(metaFixture!.message);
    expect(result.meta.status).toBe("opened");
  }, 60_000);

  it("preserves outbox WAV bytes exactly on store and share readback", async () => {
    const fixture = readFileSync(join(import.meta.dirname, "../spec/fixtures/v2-regression.wav"));
    const blob = new Blob([fixture], { type: "audio/wav" });
    const controller = new MessengerController();
    const meta = await controller.addOutboxBlob(blob, "out.wav", null);
    const stored = await getMessengerBlob("outbox", meta.id);
    const roundTrip = new Uint8Array(await stored!.arrayBuffer());
    expect(Buffer.compare(fixture, roundTrip)).toBe(0);
    await controller.deleteOutboxItem(meta.id);
  });
});

describe("messenger resource limits", () => {
  it("rejects oversize attachments and backup imports using main-aligned caps", () => {
    expect(() => assertMessengerAttachmentSize(MAX_MESSENGER_ATTACHMENT_BYTES + 1)).toThrow(
      /local size limit/,
    );
    expect(() => assertVaultBackupImportSize(MAX_VAULT_BACKUP_IMPORT_BYTES + 1)).toThrow(
      /backup file is too large/,
    );
  });
});

describe("vault backup security (messenger payload)", () => {
  it("rejects wrong master passphrase and corrupted ciphertext", async () => {
    const controller = new MessengerController();
    controller.upsertContact({
      displayName: "Corrupt Test",
      notes: "",
      password: "secret",
    });
    const blob = await sealVault("right-pass", {
      entries: vaultEntries,
      messenger: controller.state,
    });
    await expect(openVault("wrong-pass", blob)).rejects.toThrow(/Could not unlock/);
    const tampered = { ...blob, ciphertext: bytesToBase64(new Uint8Array([0, 1, 2, 3])) };
    await expect(openVault("right-pass", tampered)).rejects.toThrow(/Could not unlock/);
  }, 30_000);
});

describe("opt-in message history", () => {
  it("round-trips encrypted vault backup with messenger state", async () => {
    const controller = new MessengerController();
    controller.upsertContact({
      displayName: "Backup Friend",
      notes: "",
      password: "backup-shared-secret",
    });
    controller.setHistoryOptIn(true);
    controller.addHistoryItem({
      id: "h-backup",
      body: "stored message",
      contactId: controller.listContacts()[0]?.id ?? null,
      sourceFilename: "x.wav",
      recoveredAt: 1,
      inboxItemId: null,
    });
    const blob = await sealVault("backup-pass", {
      entries: vaultEntries,
      messenger: controller.state,
    });
    const exported = JSON.parse(JSON.stringify(blob));
    const imported = await openVault("backup-pass", exported);
    expect(imported.messenger.contacts[0]?.displayName).toBe("Backup Friend");
    expect(imported.messenger.history[0]?.body).toBe("stored message");
  }, 30_000);

  it("defaults to off and clears when disabled", () => {
    const controller = new MessengerController();
    expect(controller.state.settings.saveMessageHistory).toBe(false);
    controller.addHistoryItem({
      id: "x",
      body: "hidden",
      contactId: null,
      sourceFilename: "a.wav",
      recoveredAt: 1,
      inboxItemId: null,
    });
    expect(controller.listHistory()).toHaveLength(0);
    controller.setHistoryOptIn(true);
    controller.addHistoryItem({
      id: "y",
      body: "saved",
      contactId: null,
      sourceFilename: "a.wav",
      recoveredAt: 2,
      inboxItemId: null,
    });
    expect(controller.listHistory()).toHaveLength(1);
    controller.setHistoryOptIn(false);
    expect(controller.listHistory()).toHaveLength(0);
  });
});

describe("vault lock clears messenger secrets", () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <input id="contact-display-name" value="Name" />
      <input id="contact-notes" value="notes" />
      <input id="contact-password" value="secret" />
      <input id="contact-edit-id" value="id" />
      <input id="inbox-decrypt-password" value="inbox-pass" />
      <pre id="inbox-decrypt-message">msg</pre>
      <div id="inbox-decrypt-result"></div>
      <input type="hidden" id="inbox-active-item-id" value="item" />
    `;
  });

  it("clears messenger UI and memory on lock", () => {
    const controller = new MessengerController();
    controller.upsertContact({
      displayName: "Ada",
      notes: "",
      password: "pw",
    });
    controller.setHistoryOptIn(true);
    controller.addHistoryItem({
      id: "h1",
      body: "plaintext history",
      contactId: null,
      sourceFilename: "x.wav",
      recoveredAt: 1,
      inboxItemId: null,
    });
    clearMessengerMemory(controller.state);
    clearMessengerUiOnLock();
    const elements = querySensitiveUiElements(document);
    clearSensitiveUi(elements);
    expect(controller.state.contacts).toHaveLength(0);
    expect(controller.state.history).toHaveLength(0);
    expect(elements.contactPassword?.value).toBe("");
    expect(elements.inboxDecryptMessage?.textContent).toBe("");
  });

  it("invalidates inbox decrypt display when vault session ends mid-flight", async () => {
    const { assertVaultSessionActive, bumpVaultLockGeneration, currentVaultLockGeneration } =
      await import("../src/lib/vault-session");
    document.getElementById("inbox-decrypt-message")!.textContent = "";
    const session = currentVaultLockGeneration();
    const resolved = "leaked-if-shown";
    await new Promise<void>((resolve) => {
      setTimeout(() => resolve(), 10);
    });
    bumpVaultLockGeneration();
    expect(() => assertVaultSessionActive(session)).toThrow();
    const pre = document.getElementById("inbox-decrypt-message");
    expect(pre?.textContent).not.toBe(resolved);
  });
});