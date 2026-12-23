/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as audioDecode from "../src/lib/audio-decode";
import { getMessengerBlob } from "../src/lib/messenger/blob-store";
import { MessengerController } from "../src/lib/messenger/controller";
import type { OutboxItemMeta } from "../src/lib/messenger/types";
import type { EncryptJobResult } from "../src/lib/worker-client";

vi.mock("../src/workers/songseal.worker?worker", () => ({ default: class {} }));

let verified: Uint8Array | null = null;
let reportFailure = false;
vi.mock("../src/lib/worker-client", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/worker-client")>();
  return {
    ...real,
    encryptWithWorkerOrMain: async (...args: Parameters<typeof real.encryptWithWorkerOrMain>) => {
      const result: EncryptJobResult = await real.encryptWithWorkerOrMain(...args);
      // An extra chunk that players ignore. A WAV rebuilt from the samples would lose it.
      const marker = new TextEncoder().encode("note\x04\0\0\0same");
      const wav = new Uint8Array(result.encodedWav.length + marker.length);
      wav.set(result.encodedWav);
      wav.set(marker, result.encodedWav.length);
      new DataView(wav.buffer).setUint32(4, wav.length - 8, true);
      verified = wav.slice();
      if (reportFailure) result.integrity.payloadAuthenticated = "fail";
      return { ...result, encodedWav: wav };
    },
  };
});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const outbox: OutboxItemMeta[] = [];
let saved: Uint8Array | null = null;
let whileSaving = async () => {};

async function seal(outcome = /^Encrypted WAV saved/): Promise<void> {
  $<HTMLTextAreaElement>("encrypt-message").value = "the same bytes";
  $<HTMLInputElement>("encrypt-password").value = "QA-only-passphrase";
  $("encrypt-status").textContent = "";
  $("encrypt-save").click();
  await vi.waitFor(() => expect($("encrypt-status").textContent).toMatch(outcome), 10_000);
}

async function openVault(how: "vault-create" | "vault-unlock"): Promise<void> {
  $<HTMLInputElement>("vault-master").value = "QA-only-master-passphrase";
  $(how).click();
  await vi.waitFor(() => expect($("vault-unlocked").classList.contains("hidden")).toBe(false), 10_000);
}

async function loadDemo(): Promise<void> {
  $("generate-demo").click();
  await vi.waitFor(() => {
    expect($<HTMLButtonElement>("play-toggle").disabled).toBe(false);
    expect($<HTMLButtonElement>("play-encoded").disabled).toBe(true);
  }, 5_000);
}

describe("sealed WAV bytes", () => {
  beforeEach(async () => {
    verified = saved = null;
    outbox.length = 0;
    whileSaving = async () => {};
    if ($("encrypt-save")) return;
    document.body.innerHTML = readFileSync("index.html", "utf8")
      .replace(/^[\s\S]*<body[^>]*>/, "")
      .replace(/<script[\s\S]*?<\/script>/g, "");
    Object.defineProperty(navigator, "locks", {
      value: { request: async (_name: string, _options: object, run: (lock: object) => unknown) => run({}) },
    });
    window.songsealDesktop = {
      saveWavFile: async (_name: string, bytes: ArrayBuffer) => {
        saved = new Uint8Array(bytes.slice(0));
        await whileSaving();
        return true;
      },
    } as typeof window.songsealDesktop;
    const add = MessengerController.prototype.addOutboxBlob;
    vi.spyOn(MessengerController.prototype, "addOutboxBlob").mockImplementation(async function (
      this: MessengerController,
      ...args
    ) {
      const meta = await add.apply(this, args);
      outbox.push(meta);
      return meta;
    });
    await import("../src/main");
    await openVault("vault-create");
  }, 60_000);

  async function expectSameBytes(): Promise<void> {
    expect(verified).not.toBeNull();
    expect(audioDecode.decodeEncodedWavBytes(verified!).samples.length).toBeGreaterThan(0);
    expect(Buffer.from(saved!).equals(verified!)).toBe(true);
    const attachment = await getMessengerBlob("outbox", outbox.at(-1)!.id);
    expect(Buffer.from(await attachment!.arrayBuffer()).equals(verified!)).toBe(true);
  }

  it("saves and keeps in the Outbox exactly the bytes that were verified", async () => {
    await loadDemo();
    await seal();
    expect(outbox).toHaveLength(1);
    await expectSameBytes();
  }, 60_000);

  it("keeps the verified bytes in the Outbox when another song is loaded during the save", async () => {
    await loadDemo();
    const contacts = $<HTMLSelectElement>("encrypt-contact-fill");
    for (const value of ["ana", "ben"]) {
      contacts.append(Object.assign(document.createElement("option"), { value }));
    }
    contacts.value = "ana";
    whileSaving = async () => {
      contacts.value = "ben";
      $<HTMLInputElement>("encrypt-track-outbox").checked = false;
      await loadDemo();
    };
    await seal(/^Previous song, Demo track\.wav: Encrypted WAV saved/);
    expect($("encrypt-status").textContent).not.toContain("could not be saved");
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.contactId).toBe("ana");
    await expectSameBytes();
    $<HTMLInputElement>("encrypt-track-outbox").checked = true;
  }, 60_000);

  it("says so when the vault locks during the save, so the Outbox copy is missing", async () => {
    await loadDemo();
    whileSaving = async () => $("vault-lock").click();
    await seal(/^Encrypted WAV saved, but outbox tracking could not be saved/);
    expect(outbox).toHaveLength(0);
    await openVault("vault-unlock");
  }, 60_000);

  it.each(["the check itself fails", "the report says it failed"])("closes every way out when %s", async (how) => {
    await loadDemo();
    if (how === "the check itself fails") {
      vi.spyOn(audioDecode, "decodeEncodedWavBytes").mockImplementationOnce(() => {
        throw new Error("damaged");
      });
    } else {
      reportFailure = true;
    }
    await seal(/^Post-encode verification failed/);
    reportFailure = false;
    expect(saved).toBeNull();
    expect(outbox).toHaveLength(0);
    expect($<HTMLButtonElement>("play-encoded").disabled).toBe(true);
    expect($("integrity-report").classList.contains("hidden")).toBe(true);
  }, 60_000);
});
