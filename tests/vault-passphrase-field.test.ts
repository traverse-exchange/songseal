/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/workers/songseal.worker?worker", () => ({ default: class {} }));

const MASTER = "right passphrase";
const EDITED = "right passphrasex";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const field = () => $<HTMLInputElement>("vault-master");
const submit = (form: string) => $(form).dispatchEvent(new Event("submit", { cancelable: true }));
const status = (text: RegExp) =>
  vi.waitFor(() => expect($("vault-status").textContent).toMatch(text), { timeout: 20_000, interval: 5 });

let vault: typeof import("../src/lib/vault");
const savedLabels = async (passphrase: string) =>
  (await vault.openVault(passphrase, (await vault.loadVaultBlob())!)).entries.map((entry) => entry.label);

async function savePassword(label: string): Promise<void> {
  $("vault-status").textContent = "";
  $<HTMLInputElement>("vault-label").value = label;
  $<HTMLInputElement>("vault-password").value = "secret";
  submit("vault-form");
  await status(/Password saved/);
}

async function open(how: "create" | "unlock", editTo?: string): Promise<void> {
  field().value = MASTER;
  if (how === "create") $("vault-create").click();
  else submit("vault-locked");
  if (editTo !== undefined) field().value = editTo;
  await status(/Vault unlocked/);
}

beforeEach(async () => {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  const locks = { request: async (_name: string, _options: unknown, held: (lock: object) => unknown) => held({}) };
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
  document.body.innerHTML = readFileSync("index.html", "utf8")
    .replace(/^[\s\S]*<body[^>]*>/, "")
    .replace(/<script[\s\S]*?<\/script>/g, "");
  await import("../src/main");
  vault = await import("../src/lib/vault");
});

describe("the vault is always saved under the passphrase that opened it", () => {
  it.each(["create", "unlock"] as const)("when the box is edited during %s", async (how) => {
    if (how === "unlock") {
      await open("create");
      $("vault-lock").click();
    }
    await open(how, EDITED);
    await savePassword("one");
    expect(await savedLabels(MASTER)).toEqual(["one"]);
    await expect(savedLabels(EDITED)).rejects.toThrow();
  }, 60_000);

  it("when the box is edited or emptied while the vault is open", async () => {
    await open("create");
    for (const text of [EDITED, ""]) {
      field().value = text;
      await savePassword(text || "empty");
    }
    expect(await savedLabels(MASTER)).toHaveLength(2);
  }, 60_000);

  it("when a backup is restored", async () => {
    vi.stubGlobal("confirm", () => true);
    await open("create");
    await savePassword("in backup");
    const backup = new File([JSON.stringify(await vault.loadVaultBlob())], "backup.json");
    await savePassword("later");
    field().value = EDITED;
    Object.defineProperty($("vault-import"), "files", { value: [backup], configurable: true });
    $("vault-import").dispatchEvent(new Event("change"));
    await status(/Encrypted backup imported/);
    expect(await savedLabels(MASTER)).toEqual(["in backup"]);
  }, 60_000);

  it("when its accents are typed the other way", async () => {
    await vault.saveVaultBlob(await vault.sealVault("caf\u00e9", { entries: [] } as never));
    field().value = "cafe\u0301";
    submit("vault-locked");
    await status(/Vault unlocked/);
    await savePassword("one");
    expect(await savedLabels("caf\u00e9")).toEqual(["one"]);
  }, 60_000);

  it("and the box is emptied once the vault is open", async () => {
    await open("create", EDITED);
    expect(field().value).toBe("");
  }, 60_000);
});
