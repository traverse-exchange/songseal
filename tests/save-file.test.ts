import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_SAVED_WAV_BYTES, parseSaveRequest, protectOriginal, saveSong } from "../electron/save-file";
import { MAX_SAMPLE_COUNT } from "../src/lib/stego";
import { encodeWav } from "../src/lib/wav";

const wav = encodeWav({ sampleRate: 8000, channels: 1, samples: new Int16Array(5000).fill(7) });
const old = Buffer.from("the song that was there before");
let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "songseal-save-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.chmod(dir, 0o700);
  await fs.rm(dir, { recursive: true, force: true });
});

/** The old file is intact and nothing half-written was left beside it. */
async function expectUntouched(file: string): Promise<void> {
  expect((await fs.readFile(file)).equals(old)).toBe(true);
  expect(await fs.readdir(path.dirname(file))).toEqual([path.basename(file)]);
}

async function failWritesWith(code: string): Promise<void> {
  const probe = await fs.open(path.join(dir, "probe"), "w");
  const handle = Object.getPrototypeOf(probe) as fs.FileHandle;
  await probe.close();
  await fs.rm(path.join(dir, "probe"));
  vi.spyOn(handle, "sync").mockRejectedValue(Object.assign(new Error(code), { code }));
}

describe("saving a song on desktop", () => {
  it("writes a new file and replaces an old one with exactly the given bytes", async () => {
    const file = path.join(dir, "song.wav");
    await saveSong(file, wav);
    expect((await fs.readFile(file)).equals(wav)).toBe(true);
    await fs.writeFile(file, old);
    await saveSong(file, wav);
    expect((await fs.readFile(file)).equals(wav)).toBe(true);
    expect(await fs.readdir(dir)).toEqual(["song.wav"]);
  });

  it.each([
    ["ENOSPC", "not enough free space"],
    ["EIO", "disk reported a problem"],
  ])("keeps the old file when the write fails with %s", async (code, text) => {
    const file = path.join(dir, "song.wav");
    await fs.writeFile(file, old);
    await failWritesWith(code);
    await expect(saveSong(file, wav)).rejects.toThrow(text);
    await expectUntouched(file);
  });

  it("keeps the old file when the swap is refused", async () => {
    const file = path.join(dir, "song.wav");
    await fs.writeFile(file, old);
    vi.spyOn(fs, "rename").mockRejectedValue(Object.assign(new Error("busy"), { code: "EBUSY" }));
    await expect(saveSong(file, wav)).rejects.toThrow("Another app is using that file");
    await expectUntouched(file);
  });

  it("refuses to replace an original song, also after a rename or through a link", async () => {
    let file = path.join(dir, "before.wav");
    await fs.writeFile(file, old);
    await protectOriginal(file);
    await expect(saveSong(file, wav)).rejects.toThrow("your original song");
    await fs.rename(file, path.join(dir, "song.wav"));
    file = path.join(dir, "song.wav");
    await expect(saveSong(file, wav)).rejects.toThrow("your original song");
    await expectUntouched(file);
    if (process.platform === "win32") return;
    await fs.symlink(file, path.join(dir, "link.wav"));
    await expect(saveSong(path.join(dir, "link.wav"), wav)).rejects.toThrow("your original song");
    expect((await fs.readFile(file)).equals(old)).toBe(true);
    await fs.symlink(path.join(dir, "missing.wav"), path.join(dir, "broken.wav"));
    await expect(saveSong(path.join(dir, "broken.wav"), wav)).rejects.toThrow("link to a missing file");
  });

  it.skipIf(process.platform === "win32")("writes through a link and keeps the file's permissions", async () => {
    const file = path.join(dir, "song.wav");
    await fs.writeFile(file, old, { mode: 0o640 });
    await fs.symlink(file, path.join(dir, "link.wav"));
    await saveSong(path.join(dir, "link.wav"), wav);
    expect((await fs.lstat(path.join(dir, "link.wav"))).isSymbolicLink()).toBe(true);
    expect((await fs.readFile(file)).equals(wav)).toBe(true);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
  });

  it("lets the user replace their own song under the name of an original that is gone", async () => {
    const file = path.join(dir, "song.wav");
    await fs.writeFile(file, old);
    await protectOriginal(file);
    await fs.rm(file);
    await saveSong(file, old);
    await saveSong(file, wav);
    expect((await fs.readFile(file)).equals(wav)).toBe(true);
    expect(await fs.readdir(dir)).toEqual(["song.wav"]);
  });

  it("saves on drives that cannot link", async () => {
    vi.spyOn(fs, "link").mockRejectedValue(Object.assign(new Error("no"), { code: "EPERM" }));
    await saveSong(path.join(dir, "song.wav"), wav);
    expect(await fs.readdir(dir)).toEqual(["song.wav"]);
  });

  it("does not replace a file that appears in the last moment", async () => {
    const file = path.join(dir, "song.wav");
    await fs.writeFile(file, old);
    const stat = fs.stat;
    vi.spyOn(fs, "stat").mockImplementation((async (...args: Parameters<typeof stat>) => {
      if (path.basename(String(args[0])) === "song.wav") throw new Error("not there yet");
      return stat(...args);
    }) as typeof stat);
    await expect(saveSong(file, wav)).rejects.toThrow("just appeared");
    vi.restoreAllMocks();
    await expectUntouched(file);
  });

  it("does not replace a file that appears during the write", async () => {
    const file = path.join(dir, "song.wav");
    const probe = await fs.open(path.join(dir, "probe"), "w");
    vi.spyOn(Object.getPrototypeOf(probe) as fs.FileHandle, "sync").mockImplementation(() => fs.writeFile(file, old));
    await probe.close();
    await fs.rm(path.join(dir, "probe"));
    await expect(saveSong(file, wav)).rejects.toThrow("just appeared");
    await expectUntouched(file);
  });

  // Root can write anywhere, so these mean nothing for it.
  it.skipIf(process.getuid?.() === 0)("respects a read-only file", async () => {
    const file = path.join(dir, "song.wav");
    await fs.writeFile(file, old);
    await fs.chmod(file, 0o444);
    await expect(saveSong(file, wav)).rejects.toThrow("not allowed to write");
    await expectUntouched(file);
    await fs.chmod(file, 0o644);
  });
  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")("reports a folder it may not write to", async () => {
    await fs.chmod(dir, 0o500);
    await expect(saveSong(path.join(dir, "song.wav"), wav)).rejects.toThrow("not allowed to write");
  });

  it("leaves the old file whole when the app is killed during the write", async () => {
    const file = path.join(dir, "song.wav");
    await fs.writeFile(file, old);
    const script = path.join(os.tmpdir(), `songseal-kill-${process.pid}.mjs`);
    await build({
      stdin: {
        contents: `import { saveSong } from "./electron/save-file.ts";
          console.log("go");
          await saveSong(process.argv[2], new Uint8Array(400_000_000));`,
        resolveDir: process.cwd(),
      },
      bundle: true, platform: "node", format: "esm", outfile: script, logLevel: "silent",
    });
    const child = spawn(process.execPath, [script, file], { stdio: ["ignore", "pipe", "inherit"] });
    const closed = new Promise((resolve) => child.on("exit", resolve));
    // Kill it as soon as part of the new song is on the disk.
    await vi.waitFor(async () => expect((await fs.readdir(dir)).length).toBe(2), { timeout: 15_000, interval: 1 });
    child.kill("SIGKILL");
    await closed;
    await fs.rm(script);
    expect((await fs.readFile(file)).equals(old)).toBe(true);
  }, 30_000);
});

describe("checking a save request", () => {
  it("never lets the page choose a folder", () => {
    for (const name of ["../../evil.wav", "C:\\Windows\\evil.wav", "/etc/evil.wav", "\\\\server\\share\\evil.wav"]) {
      expect(parseSaveRequest(name, wav).name).toBe("evil.wav");
    }
    expect(parseSaveRequest("a\u0000b?.wav", wav).name).toBe("a-b-.wav");
    expect(parseSaveRequest("...", wav).name).toBe("song.wav");
    expect(parseSaveRequest("Ünïcödé 歌 (1).wav", wav).name).toBe("Ünïcödé 歌 (1).wav");
    expect(parseSaveRequest("song\u202evaw.exe", wav).name).toBe("songvaw.exe.wav");
    for (const letter of ["x", "歌", "👩‍👩‍👧‍👦"]) {
      const { name } = parseSaveRequest(letter.repeat(5000), wav);
      expect(Buffer.byteLength(name)).toBeLessThan(256);
      expect(name).not.toContain("\ufffd");
    }
  });

  it("only accepts WAV bytes of a possible size", () => {
    expect(() => parseSaveRequest("a.wav", "text")).toThrow("not valid");
    expect(() => parseSaveRequest({}, wav)).toThrow("not valid");
    expect(() => parseSaveRequest("a.wav", new Uint8Array(100))).toThrow("Only WAV");
    expect(MAX_SAVED_WAV_BYTES).toBe(MAX_SAMPLE_COUNT * 2 + 44);
  });
});
