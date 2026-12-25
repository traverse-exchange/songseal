/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import { MAX_VAULT_BACKUP_BYTES, MAX_VAULT_BACKUP_IMPORT_BYTES } from "../src/lib/messenger/limits";
import type { MessengerState } from "../src/lib/messenger/types";
import type { VaultEntry } from "../src/lib/vault";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";

vi.mock("../src/workers/songseal.worker?worker", () => ({ default: class {} }));

const MASTER = "master passphrase";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (text: RegExp, id = "vault-status") =>
  vi.waitFor(() => expect($(id).textContent).toMatch(text), { timeout: 20_000, interval: 5 });

let vault: typeof import("../src/lib/vault");
let downloaded: Blob | undefined;

const saved = async () => vault.openVault(MASTER, (await vault.loadVaultBlob())!);
const fileSize = async () => vault.serializeVaultBackup((await vault.loadVaultBlob())!).length;
const entry = (id: string, note: string): VaultEntry => ({ id, label: id, password: "secret", note, createdAt: 1 });
const messages = (count: number, body: string): MessengerState => ({
  ...defaultMessengerState(),
  settings: { saveMessageHistory: true },
  history: Array.from({ length: count }, (_, i) => ({
    id: `message-${i}`,
    body,
    contactId: null,
    sourceFilename: "song.wav",
    recoveredAt: 1,
    inboxItemId: null,
  })),
});

/** Save a vault as a build without the size limit would, and open it in the page. */
async function openVaultWith(entries: VaultEntry[], messenger = defaultMessengerState()): Promise<void> {
  await vault.saveVaultBlob(await vault.sealVault(MASTER, sealVaultPayloadShape(entries, messenger)));
  $<HTMLInputElement>("vault-master").value = MASTER;
  $("vault-locked").dispatchEvent(new Event("submit", { cancelable: true }));
  await status(/Vault unlocked/);
}

async function addPassword(label: string, note: string, outcome: RegExp): Promise<void> {
  $("vault-status").textContent = "";
  $<HTMLInputElement>("vault-label").value = label;
  $<HTMLInputElement>("vault-password").value = "secret";
  $<HTMLInputElement>("vault-note").value = note;
  $("vault-form").dispatchEvent(new Event("submit", { cancelable: true }));
  await status(outcome);
}

async function deletePassword(label: string): Promise<void> {
  const row = [...document.querySelectorAll("#vault-list li")].find((item) => item.querySelector("h3")?.textContent === label)!;
  [...row.querySelectorAll("button")].find((button) => button.textContent === "Delete")!.click();
  await status(/Vault entry removed/);
}

async function exportBackup(outcome: RegExp): Promise<File> {
  downloaded = undefined;
  $("vault-status").textContent = "";
  $("vault-export").click();
  await status(outcome);
  return new File([downloaded!], "backup.json");
}

async function importBackup(file: File, outcome: RegExp): Promise<void> {
  $("vault-status").textContent = "";
  Object.defineProperty($("vault-import"), "files", { value: [file], configurable: true });
  $("vault-import").dispatchEvent(new Event("change"));
  await status(outcome);
}

/** Export, lose the device, and import into a new vault. */
async function loseDeviceAndRestore(): Promise<void> {
  const before = await saved();
  const file = await exportBackup(/backup downloaded/);
  await vault.clearVaultBlob();
  $("vault-lock").click();
  $<HTMLInputElement>("vault-master").value = MASTER;
  $("vault-create").click();
  await status(/Vault unlocked/);
  await importBackup(file, /Encrypted backup imported/);
  expect(await saved()).toEqual(before);
}

beforeEach(async () => {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  const locks = { request: async (_name: string, _options: unknown, held: (lock: object) => unknown) => held({}) };
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
  vi.stubGlobal("confirm", () => true);
  vi.spyOn(URL, "createObjectURL").mockImplementation((file) => ((downloaded = file as Blob), "blob:backup"));
  document.body.innerHTML = readFileSync("index.html", "utf8")
    .replace(/^[\s\S]*<body[^>]*>/, "")
    .replace(/<script[\s\S]*?<\/script>/g, "");
  await import("../src/main");
  vault = await import("../src/lib/vault");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a vault at the size limit", () => {
  it("is refused one step above it, and can be restored exactly at it", async () => {
    // Every three bytes of contents add four to the file.
    const room = async () => Math.floor((MAX_VAULT_BACKUP_BYTES - (await fileSize())) / 4) * 3;
    await openVaultWith([entry("first", "n".repeat(6_000_000))]);
    await addPassword("filler", "", /Password saved/);
    await deletePassword("filler");
    const row = JSON.stringify({ ...entry("last", ""), id: "x".repeat(16), createdAt: Date.now() }).length + 1;
    const note = "n".repeat((await room()) - row);

    await addPassword("last", `${note}nnnnnn`, /Not saved: your vault would be too large to back up \(maximum 8 MiB\)/);
    expect((await saved()).entries.map(({ label }) => label)).toEqual(["first"]);
    expect($("vault-list").textContent).not.toContain("last");

    await addPassword("last", note, /Password saved/);
    expect(MAX_VAULT_BACKUP_BYTES - (await fileSize())).toBeLessThan(8);
    await loseDeviceAndRestore();
  }, 60_000);

  it("can still have entries deleted, and then others added", async () => {
    await openVaultWith([entry("big", "n".repeat(6_200_000)), entry("small", "")]);
    await addPassword("more", "n".repeat(200_000), /Not saved/);
    await deletePassword("big");
    await addPassword("more", "n".repeat(200_000), /Password saved/);
    expect((await saved()).entries.map(({ label }) => label).sort()).toEqual(["more", "small"]);
  }, 60_000);
});

describe("opening an Inbox song when there is no room to keep its message", () => {
  const secret = "m".repeat(200_000);
  async function openSong(): Promise<void> {
    const worker = await import("../src/lib/worker-client");
    vi.spyOn(worker, "decryptWithWorkerOrMain").mockResolvedValue(secret);
    const { putMessengerBlob } = await import("../src/lib/messenger/blob-store");
    await putMessengerBlob("inbox", "song", new Blob([new Uint8Array(8)]));
    const kept = messages(1, "kept");
    kept.inbox = [{ id: "song", filename: "song.wav", sizeBytes: 8, importedAt: 1, contactId: null, status: "sealed" }];
    await openVaultWith([entry("big", "n".repeat(6_200_000))], kept);

    $<HTMLInputElement>("inbox-active-item-id").value = "song";
    $<HTMLInputElement>("inbox-decrypt-password").value = "pw";
    $("inbox-decrypt-run").click();
  }

  it("shows the message, says it was not kept, and saves the rest", async () => {
    await openSong();
    await status(/Message recovered, but history could not be saved: Not saved: your vault would be too large/, "inbox-status");
    expect($("inbox-decrypt-message").textContent).toBe(secret);
    expect($("inbox-decrypt-result").classList.contains("hidden")).toBe(false);
    const { messenger } = await saved();
    expect(messenger.history.map(({ body }) => body)).toEqual(["kept"]);
    expect(messenger.inbox[0]!.status).toBe("opened");

    // The message must not slip into a later save.
    await deletePassword("big");
    expect((await saved()).messenger.history).toHaveLength(1);
  }, 60_000);

  it.each(["sealVault", "loadVaultBlob"] as const)("keeps memory empty if the vault locks during %s", async (step) => {
    const { MessengerController } = await import("../src/lib/messenger/controller");
    const decrypt = vi.spyOn(MessengerController.prototype, "decryptInboxItem");
    await openSong();
    const original = vault[step] as (...args: unknown[]) => Promise<never>;
    const lockAfter = vi.spyOn(vault, step).mockImplementationOnce(async (...args: unknown[]) => {
      const result = await original(...args);
      $("vault-lock").click();
      return result;
    });
    await status(/locked/i, "inbox-status");
    const { drainVaultOperationQueue } = await import("../src/lib/vault-lifecycle");
    await drainVaultOperationQueue();

    expect(lockAfter).toHaveBeenCalled();
    expect(decrypt.mock.contexts[0]!.state.history).toEqual([]);
    expect($("inbox-decrypt-message").textContent).toBe("");
    expect((await saved()).messenger.inbox[0]!.status).toBe("sealed");
  }, 60_000);
});

describe("a backup that is restored after the device is lost", () => {
  it.each([
    ["two-byte letters", "é"],
    ["three-byte letters", "語"],
    ["emoji", "🎵"],
    ["characters that JSON has to escape", '"\\\n\u0001'],
    ["half of an emoji", "\ud83c"],
  ])("returns the most messages allowed, made of %s", async (_, text) => {
    // JSON writes some characters as six bytes.
    const bytes = Buffer.byteLength(JSON.stringify(text)) - 2;
    await openVaultWith([entry("one", text)], messages(500, text.repeat(Math.floor(12_000 / bytes))));
    expect(await fileSize()).toBeGreaterThan(MAX_VAULT_BACKUP_BYTES * 0.95);
    expect(await fileSize()).toBeLessThanOrEqual(MAX_VAULT_BACKUP_BYTES);
    await loseDeviceAndRestore();
  }, 60_000);
});

describe("a vault that an earlier build let grow too large", () => {
  it("opens, and its backup can be restored", async () => {
    await openVaultWith([entry("one", "")], messages(8, "m".repeat(1_900_000)));
    expect(await fileSize()).toBeGreaterThan(2 * MAX_VAULT_BACKUP_BYTES);
    await loseDeviceAndRestore();
  }, 60_000);

  it("can be made smaller but not larger, and loses nothing by itself", async () => {
    await openVaultWith([entry("big", "n".repeat(7_000_000)), entry("small", "")], messages(2, "m".repeat(1_000)));
    const before = await saved();
    await addPassword("more", "", /Not saved/);
    expect(await saved()).toEqual(before);

    const toggle = $<HTMLInputElement>("history-opt-in");
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change"));
    await status(/disabled and cleared/, "history-status");
    expect((await saved()).entries).toEqual(before.entries);

    await deletePassword("big");
    await addPassword("more", "", /Password saved/);
  }, 60_000);

  it("is still exported when even importing has a limit, with a warning", async () => {
    await openVaultWith([]);
    const blob = (await vault.loadVaultBlob())!;
    await vault.saveVaultBlob({ ...blob, ciphertext: "A".repeat(MAX_VAULT_BACKUP_IMPORT_BYTES) });
    const file = await exportBackup(/too large to import again \(maximum 64 MiB\), so do not rely on it/);
    expect(file.size).toBeGreaterThan(MAX_VAULT_BACKUP_IMPORT_BYTES);
    expect($("vault-status").classList.contains("error")).toBe(true);
  }, 60_000);
});
