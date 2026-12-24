/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { embedMessage } from "../src/lib/stego";
import { encodeWav } from "../src/lib/wav";
import { injectStorageFault } from "./helpers/storage-faults";

vi.mock("../src/workers/songseal.worker?worker", () => ({ default: class {} }));

const MASTER = "master passphrase";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (text: RegExp, id = "vault-status") =>
  vi.waitFor(() => expect($(id).textContent).toMatch(text), { timeout: 20_000, interval: 5 });

let vault: typeof import("../src/lib/vault");
const saved = async () => vault.openVault(MASTER, (await vault.loadVaultBlob())!);
const savedLabels = async () => (await saved()).entries.map((entry) => entry.label);

function pick(input: string, file: File): void {
  Object.defineProperty($(input), "files", { value: [file], configurable: true });
  $(input).dispatchEvent(new Event("change"));
}

async function savePassword(label: string): Promise<void> {
  $("vault-status").textContent = "";
  $<HTMLInputElement>("vault-label").value = label;
  $<HTMLInputElement>("vault-password").value = "secret";
  $("vault-form").dispatchEvent(new Event("submit", { cancelable: true }));
  await status(/Password saved/);
}

// Made before any test reloads the app's modules, which the sealing code does not expect.
let song: File;
beforeAll(async () => {
  const tone = Int16Array.from({ length: 8000 }, (_, i) => Math.sin(i / 3) * 5000);
  const samples = await embedMessage(tone, "the secret", "song password");
  song = new File([encodeWav({ sampleRate: 8000, channels: 1, samples })], "a.wav", { type: "audio/wav" });
});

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
  $<HTMLInputElement>("vault-master").value = MASTER;
  $("vault-create").click();
  await status(/Vault unlocked/);
});
afterEach(() => {
  injectStorageFault(null).restore();
  vault.__test_setOnVaultBlobPut(null);
  vi.unstubAllGlobals();
});

describe("choosing another backup while the first is being saved", () => {
  const exported = async () => new File([JSON.stringify(await vault.loadVaultBlob())], "backup.json");

  async function backupThenImport(whileSaving: (emptyBackup: File) => void): Promise<void> {
    const emptyBackup = await exported();
    await savePassword("old");
    const backup = await exported();
    await savePassword("new");
    vault.__test_setOnVaultBlobPut(() => {
      vault.__test_setOnVaultBlobPut(null);
      whileSaving(emptyBackup);
    });
    pick("vault-import", backup);
  }

  it("shows the vault that was saved when the second import is cancelled", async () => {
    vi.stubGlobal("confirm", vi.fn().mockReturnValueOnce(true).mockReturnValue(false));
    await backupThenImport((emptyBackup) => pick("vault-import", emptyBackup));
    await status(/Import cancelled/);
    expect(await savedLabels()).toEqual(["old"]);
    expect($("vault-list").textContent).toContain("old");
    expect($("vault-list").textContent).not.toContain("new");
    await savePassword("after");
    expect((await savedLabels()).sort()).toEqual(["after", "old"]);
  }, 60_000);

  it("leaves the vault alone if it was locked before the second one's turn", async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    await backupThenImport((emptyBackup) => {
      pick("vault-import", emptyBackup);
      $("vault-lock").click();
    });
    await status(/locked before the backup was imported/);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect($("vault-list").textContent).not.toContain("old");
  }, 60_000);
});

describe("a recovered message whose history could not be saved", () => {
  it("is not saved later with something else", async () => {
    const toggle = $<HTMLInputElement>("history-opt-in");
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await vi.waitFor(async () => expect((await saved()).messenger.settings.saveMessageHistory).toBe(true), 20_000);

    const recover = async (outcome: RegExp) => {
      $("decrypt-status").textContent = "";
      pick("decrypt-file", song);
      await status(/WAV loaded/, "decrypt-status");
      $<HTMLInputElement>("decrypt-password").value = "song password";
      $("decrypt-run").click();
      await status(outcome, "decrypt-status");
    };

    const fault = injectStorageFault("full", 1);
    await recover(/history could not be saved/);
    fault.restore();
    await savePassword("later");
    expect((await saved()).messenger.history).toEqual([]);
    await recover(/^Message recovered\.$/);
    expect((await saved()).messenger.history).toMatchObject([{ body: "the secret" }]);
  }, 60_000);
});
