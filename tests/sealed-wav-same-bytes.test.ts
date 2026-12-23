/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeEncodedWavBytes } from "../src/lib/audio-decode";
import { getMessengerBlob } from "../src/lib/messenger/blob-store";
import { MessengerController } from "../src/lib/messenger/controller";
import type { EncryptJobResult } from "../src/lib/worker-client";

vi.mock("../src/workers/songseal.worker?worker", () => ({ default: class {} }));

let verified: Uint8Array | null = null;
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
      return { ...result, encodedWav: wav };
    },
  };
});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const outboxIds: string[] = [];
let saved: Uint8Array | null = null;
let whileSaving = async () => {};

async function seal(): Promise<void> {
  $<HTMLTextAreaElement>("encrypt-message").value = "the same bytes";
  $<HTMLInputElement>("encrypt-password").value = "QA-only-passphrase";
  $("encrypt-status").textContent = "";
  $("encrypt-save").click();
  await vi.waitFor(() => expect($("encrypt-status").textContent).toMatch(/^Encrypted WAV saved/), 10_000);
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
      outboxIds.push(meta.id);
      return meta;
    });
    await import("../src/main");
    $<HTMLInputElement>("vault-master").value = "QA-only-master-passphrase";
    $("vault-create").click();
    await vi.waitFor(() => expect($("vault-unlocked").classList.contains("hidden")).toBe(false), 10_000);
  }, 60_000);

  async function expectSameBytes(): Promise<void> {
    expect(verified).not.toBeNull();
    expect(decodeEncodedWavBytes(verified!).samples.length).toBeGreaterThan(0);
    expect(Buffer.from(saved!).equals(verified!)).toBe(true);
    const attachment = await getMessengerBlob("outbox", outboxIds.at(-1)!);
    expect(Buffer.from(await attachment!.arrayBuffer()).equals(verified!)).toBe(true);
  }

  it("saves and keeps in the Outbox exactly the bytes that were verified", async () => {
    await loadDemo();
    await seal();
    expect(outboxIds).toHaveLength(1);
    await expectSameBytes();
  }, 60_000);

  it("keeps the verified bytes in the Outbox when another song is loaded during the save", async () => {
    await loadDemo();
    whileSaving = loadDemo;
    await seal();
    expect($("encrypt-status").textContent).not.toContain("could not be saved");
    expect(outboxIds).toHaveLength(2);
    await expectSameBytes();
  }, 60_000);
});
