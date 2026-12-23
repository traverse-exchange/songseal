/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { embedMessage } from "../src/lib/stego";
import { loadVaultBlob } from "../src/lib/vault";
import { encodeWav } from "../src/lib/wav";

vi.mock("../src/workers/songseal.worker?worker", () => ({ default: class {} }));

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (id: string) => $(id).textContent ?? "";
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const saves: string[] = [];
let duringSave = async () => {};

function tone(seconds: number, pitch: number): Int16Array {
  return Int16Array.from({ length: 8000 * seconds }, (_, i) => Math.sin((i / 8000) * pitch * 6.283) * 5000);
}
const wavFile = (name: string, samples: Int16Array) =>
  new File([encodeWav({ sampleRate: 8000, channels: 1, samples })], name, { type: "audio/wav" });

/** A file the test lets the app finish reading when it chooses to. */
function slow(file: File): { file: File; release: () => void } {
  let release = () => {};
  const wait = new Promise<void>((done) => (release = done));
  const read = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => {
    await wait;
    return read();
  };
  return { file, release };
}

function pick(input: string, file: File): void {
  Object.defineProperty($(input), "files", { value: [file], configurable: true });
  $(input).dispatchEvent(new Event("change"));
}

function type(input: string, value: string): void {
  $<HTMLInputElement>(input).value = value;
  $(input).dispatchEvent(new Event("input"));
}

describe("choosing another song while one is being worked on", () => {
  const a = wavFile("a.wav", tone(1, 440));
  const b = wavFile("b.wav", tone(2, 220));
  let sealedA: File;
  let sealedB: File;

  beforeAll(async () => {
    document.body.innerHTML = readFileSync("index.html", "utf8")
      .replace(/^[\s\S]*<body[^>]*>/, "")
      .replace(/<script[\s\S]*?<\/script>/g, "");
    window.songsealDesktop = {
      isDesktop: true,
      saveWavFile: async (name: string) => {
        saves.push(name);
        await duringSave();
        return true;
      },
    };
    sealedA = wavFile("sealed-a.wav", await embedMessage(tone(1, 440), "message A", "password A"));
    sealedB = wavFile("sealed-b.wav", await embedMessage(tone(2, 220), "message B", "password B"));
    await import("../src/main");
  }, 60_000);

  beforeEach(() => {
    saves.length = 0;
  });

  it("keeps the last song chosen when an earlier one finishes loading later", async () => {
    const late = slow(wavFile("a.wav", tone(1, 440)));
    pick("encrypt-file", late.file);
    pick("encrypt-file", b);
    await vi.waitFor(() => expect(status("encrypt-status")).toMatch(/^Song ready/));
    late.release();
    await settle();
    expect(status("encrypt-file-meta")).toMatch(/^b\.wav/);

    const lateSealed = slow(new File([sealedA], "sealed-a.wav"));
    pick("decrypt-file", lateSealed.file);
    pick("decrypt-file", sealedB);
    await vi.waitFor(() => expect(status("decrypt-status")).toMatch(/^WAV loaded/));
    lateSealed.release();
    await settle();
    expect(status("decrypt-file-meta")).toMatch(/^sealed-b\.wav/);
  });

  it("never saves the song before when another is chosen during sealing", async () => {
    pick("encrypt-file", a);
    await vi.waitFor(() => expect(status("encrypt-status")).toMatch(/^Song ready/));
    type("encrypt-message", "secret");
    type("encrypt-password", "password");
    $("encrypt-save").click();
    await settle();
    pick("encrypt-file", b);
    await vi.waitFor(() => expect($<HTMLButtonElement>("encrypt-save").disabled).toBe(false), 20_000);
    await settle();
    expect(saves).toEqual([]);
    expect(status("encrypt-status")).toMatch(/^Song ready/);
    expect(status("encrypt-file-meta")).toMatch(/^b\.wav/);
    expect($<HTMLButtonElement>("play-encoded").disabled).toBe(true);
    expect($("integrity-report").classList.contains("hidden")).toBe(true);

    $("encrypt-save").click();
    await vi.waitFor(() => expect(status("encrypt-status")).toMatch(/^Encrypted WAV saved/), 20_000);
    expect(saves).toEqual(["b (1).wav"]);
  }, 60_000);

  it("cannot seal the song before while a new one is loading", async () => {
    const late = slow(wavFile("a.wav", tone(1, 440)));
    pick("encrypt-file", late.file);
    expect(status("encrypt-file-meta")).toBe("a.wav");
    expect($<HTMLButtonElement>("play-encoded").disabled).toBe(true);
    $("encrypt-save").click();
    await settle();
    expect(saves).toEqual([]);
    expect($<HTMLButtonElement>("encrypt-save").disabled).toBe(false);
    late.release();
    await vi.waitFor(() => expect(status("encrypt-status")).toMatch(/^Song ready/));
    $("encrypt-save").click();
    await vi.waitFor(() => expect(status("encrypt-status")).toMatch(/^Encrypted WAV saved/), 20_000);
    expect(saves).toEqual(["a (1).wav"]);
  }, 60_000);

  it("can cancel sealing and then seal the same song again", async () => {
    $("encrypt-save").click();
    await settle();
    $("encrypt-cancel").click();
    await vi.waitFor(() => expect(status("encrypt-status")).toBe("Encryption cancelled."), 20_000);
    expect(saves).toEqual([]);
    $("encrypt-save").click();
    await vi.waitFor(() => expect(status("encrypt-status")).toMatch(/^Encrypted WAV saved/), 20_000);
    expect(saves).toHaveLength(1);
  }, 60_000);

  async function recoverA(): Promise<void> {
    pick("decrypt-file", sealedA);
    await vi.waitFor(() => expect(status("decrypt-status")).toMatch(/^WAV loaded/));
    type("decrypt-password", "password A");
    $("decrypt-run").click();
    await vi.waitFor(() => expect(status("decrypt-message")).toBe("message A"), 20_000);
  }

  it.each([
    ["the file", () => pick("decrypt-file", sealedB)],
    ["the password", () => type("decrypt-password", "password")],
  ])("clears the recovered message when %s changes", async (_what, change) => {
    await recoverA();
    change();
    expect(status("decrypt-message")).toBe("");
    expect($("decrypt-result").classList.contains("hidden")).toBe(true);
    await settle();
  }, 60_000);

  it("never shows a message for a song that is no longer chosen", async () => {
    pick("decrypt-file", sealedA);
    await vi.waitFor(() => expect(status("decrypt-status")).toMatch(/^WAV loaded/));
    type("decrypt-password", "password A");
    $("decrypt-run").click();
    pick("decrypt-file", sealedB);
    await vi.waitFor(() => expect($<HTMLButtonElement>("decrypt-run").disabled).toBe(false), 20_000);
    await settle();
    expect(status("decrypt-message")).toBe("");
    expect(status("decrypt-status")).toMatch(/^WAV loaded/);
  }, 60_000);

  it("says so when the clipboard is refused", async () => {
    await recoverA();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => { throw new DOMException("denied", "NotAllowedError"); } },
      configurable: true,
    });
    $("copy-message").click();
    await vi.waitFor(() => expect(status("decrypt-status")).toMatch(/^Could not copy/));
  }, 60_000);

  describe("with a vault", () => {
    const inboxItem = (name: string) =>
      [...document.querySelectorAll<HTMLElement>("#inbox-list li")]
        .find((item) => item.textContent?.includes(name))
        ?.querySelector<HTMLButtonElement>("button");

    beforeAll(async () => {
      window.confirm = () => true;
      Object.defineProperty(navigator, "locks", {
        value: { request: async (_name: string, _options: object, run: (lock: object) => unknown) => run({}) },
      });
      type("vault-master", "correct horse battery staple");
      $("vault-create").click();
      await vi.waitFor(() => expect($("vault-unlocked").classList.contains("hidden")).toBe(false), 20_000);
      for (const file of [sealedA, sealedB]) {
        pick("inbox-import-file", file);
        await vi.waitFor(() => expect(inboxItem(file.name)).toBeTruthy(), 20_000);
        await settle();
      }
    }, 60_000);

    it("does not show an Inbox message after another song is chosen during the vault save", async () => {
      inboxItem("sealed-a.wav")!.click();
      type("inbox-decrypt-password", "password A");
      // Recovering a message only decrypts, so the first encryption is the vault being saved.
      const encrypt = vi.spyOn(crypto.subtle, "encrypt").mockImplementationOnce(async (...args) => {
        inboxItem("sealed-b.wav")!.click();
        return crypto.subtle.encrypt(...args);
      });
      $("inbox-decrypt-run").click();
      await vi.waitFor(() => expect(encrypt).toHaveBeenCalledTimes(2), 20_000);
      await settle();
      await settle();
      encrypt.mockRestore();
      expect(status("inbox-decrypt-message")).toBe("");
      expect($("inbox-decrypt-result").classList.contains("hidden")).toBe(true);
      expect(status("inbox-status")).not.toMatch(/recovered/);
    }, 60_000);

    it("stopping an Inbox message by choosing another song is not an error", async () => {
      inboxItem("sealed-a.wav")!.click();
      type("inbox-decrypt-password", "password A");
      $("inbox-decrypt-run").click();
      inboxItem("sealed-b.wav")!.click();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect($("inbox-status").classList.contains("error")).toBe(false);
      expect(status("inbox-decrypt-message")).toBe("");
    }, 60_000);

    it("refuses an oversized backup without reading it", async () => {
      const huge = new File(["{}"], "huge.json");
      Object.defineProperty(huge, "size", { value: 2 ** 31 });
      const read = vi.spyOn(huge, "text");
      pick("vault-import", huge);
      await vi.waitFor(() => expect(status("vault-status")).toMatch(/too large/i));
      expect(read).not.toHaveBeenCalled();
    }, 60_000);

    it("does not record a song in a vault that was replaced while it was being saved", async () => {
      const backup = new File([JSON.stringify(await loadVaultBlob())], "backup.json");
      type("vault-master", "correct horse battery staple");
      $<HTMLInputElement>("encrypt-track-outbox").checked = true;
      duringSave = async () => {
        pick("vault-import", backup);
        await vi.waitFor(() => expect(status("vault-status")).toMatch(/^Encrypted backup imported/), 20_000);
      };
      $("encrypt-save").click();
      await vi.waitFor(() => expect(status("encrypt-status")).toMatch(/saved/), 30_000);
      duringSave = async () => {};
      expect($("encrypt-status").classList.contains("error")).toBe(true);
      expect(document.querySelectorAll("#outbox-list li audio, #outbox-list li button")).toHaveLength(0);
    }, 60_000);
  });
});
