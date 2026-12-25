import { describe, expect, it, vi } from "vitest";
import {
  EXPORT_PART_BYTES,
  saveVaultBackupViaCapacitor,
  saveWavViaCapacitor,
  removeOldExports,
  type MobileSaveDeps,
} from "../src/lib/mobile-save";

function mockDeps(overrides?: Partial<MobileSaveDeps>): MobileSaveDeps {
  return {
    isNativePlatform: () => true,
    filesystem: {
      writeFile: vi.fn().mockResolvedValue(undefined),
      appendFile: vi.fn().mockResolvedValue(undefined),
      getUri: vi.fn().mockResolvedValue({ uri: "file:///cache/song.wav" }),
      readdir: vi.fn().mockResolvedValue({ files: [] }),
      rmdir: vi.fn().mockResolvedValue(undefined),
    },
    share: {
      share: vi.fn().mockResolvedValue(undefined),
    },
    ...overrides,
  };
}

describe("saveWavViaCapacitor", () => {
  it("writes base64 to cache and opens the share sheet", async () => {
    const deps = mockDeps();
    const blob = new Blob([new Uint8Array([82, 73, 70, 70])], { type: "audio/wav" });
    const result = await saveWavViaCapacitor(blob, "encoded.wav", deps);
    expect(result).toBe("saved");
    expect(deps.filesystem.writeFile).toHaveBeenCalledOnce();
    const writeArg = vi.mocked(deps.filesystem.writeFile).mock.calls[0]![0];
    expect(writeArg.recursive).toBe(true);
    expect(writeArg.data).toBe(btoa("RIFF"));
    expect(deps.share.share).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(deps.share.share).mock.calls[0])).not.toMatch(/songseal|encoded|sealed|password|message/i);
    expect(writeArg.path).toMatch(/^exports\/\d+\/encoded\.wav$/);
    expect(deps.filesystem.rmdir).not.toHaveBeenCalled();
  });

  it.each([0, 1, EXPORT_PART_BYTES, EXPORT_PART_BYTES + 1, EXPORT_PART_BYTES * 2 + 5])("hands over %i bytes in parts that make the same file", async (size) => {
    const song = Uint8Array.from({ length: size }, (_, i) => (i * 31) % 251);
    const deps = mockDeps();
    await saveWavViaCapacitor(new Blob([song]), "song.wav", deps);
    const calls = [vi.mocked(deps.filesystem.writeFile), vi.mocked(deps.filesystem.appendFile)].flatMap((call) => call.mock.calls.map(([options]) => options));
    expect(new Set(calls.map((call) => call.path)).size).toBe(1);
    // The phone decodes each part by itself and adds it to the file.
    const parts = calls.map((call) => Buffer.from(call.data as string, "base64"));
    expect(Buffer.concat(parts).equals(Buffer.from(song))).toBe(true);
    expect(Math.max(...parts.map((part) => part.length))).toBeLessThanOrEqual(EXPORT_PART_BYTES);
  });

  it("removes the copy and shares nothing when a later part cannot be written", async () => {
    const deps = mockDeps();
    vi.mocked(deps.filesystem.appendFile).mockRejectedValue(new Error("No space left"));
    await expect(saveWavViaCapacitor(new Blob([new Uint8Array(EXPORT_PART_BYTES + 1)]), "song.wav", deps)).rejects.toThrow("No space left");
    expect(deps.filesystem.rmdir).toHaveBeenCalledOnce();
    expect(deps.share.share).not.toHaveBeenCalled();
  });

  it("returns cancelled when the share sheet is dismissed", async () => {
    const deps = mockDeps({
      share: {
        share: vi.fn().mockRejectedValue(new Error("Share canceled")),
      },
    });
    const blob = new Blob([new Uint8Array([1])], { type: "audio/wav" });
    const result = await saveWavViaCapacitor(blob, "out.wav", deps);
    expect(result).toBe("cancelled");
    expect(deps.filesystem.rmdir).not.toHaveBeenCalled();
  });

  it("removes the copy when sharing fails outright", async () => {
    const deps = mockDeps({ share: { share: vi.fn().mockRejectedValue(new Error("No app available")) } });
    await expect(saveWavViaCapacitor(new Blob(["x"]), "out.wav", deps)).rejects.toThrow("No app available");
    expect(deps.filesystem.rmdir).toHaveBeenCalledOnce();
  });

  it("sanitizes unsafe file names", async () => {
    const deps = mockDeps();
    const blob = new Blob([new Uint8Array([0])], { type: "audio/wav" });
    await saveWavViaCapacitor(blob, 'bad/name:"test"', deps);
    const writeArg = vi.mocked(deps.filesystem.writeFile).mock.calls[0]![0];
    expect(writeArg.path).toMatch(/\/bad-name--test-\.wav$/);
  });
});

describe("saveVaultBackupViaCapacitor", () => {
  it("shares the backup as JSON and keeps the copy for the receiving app to read", async () => {
    const deps = mockDeps();
    const blob = new Blob(['{"v":1}'], { type: "application/json" });
    expect(await saveVaultBackupViaCapacitor(blob, "songseal-vault-backup.json", deps)).toBe("saved");
    const written = vi.mocked(deps.filesystem.writeFile).mock.calls[0]![0];
    expect(written.path).toMatch(/songseal-vault-backup\.json$/);
    expect(atob(written.data as string)).toBe('{"v":1}');
    expect(deps.share.share).toHaveBeenCalledOnce();
    expect(deps.filesystem.rmdir).not.toHaveBeenCalled();
  });

  it("reports a dismissed share sheet as cancelled", async () => {
    const deps = mockDeps({ share: { share: vi.fn().mockRejectedValue(new Error("Share canceled")) } });
    const result = await saveVaultBackupViaCapacitor(new Blob(["{}"]), "backup", deps);
    expect(result).toBe("cancelled");
    expect(vi.mocked(deps.filesystem.writeFile).mock.calls[0]![0].path).toMatch(/backup\.json$/);
  });
});

describe("removeOldExports", () => {
  it("deletes copies older than an hour and anything it cannot date", async () => {
    const deps = mockDeps();
    const recent = String(Date.now() - 60_000);
    const old = String(Date.now() - 2 * 60 * 60 * 1000);
    vi.mocked(deps.filesystem.readdir).mockResolvedValue({
      files: [recent, old, "1700000000000-song.wav"].map((name) => ({ name, type: "directory", size: 0, mtime: 0, uri: "" })),
    });
    await removeOldExports(deps);
    expect(vi.mocked(deps.filesystem.rmdir).mock.calls.map(([call]) => call.path)).toEqual([
      `exports/${old}`,
      "exports/1700000000000-song.wav",
    ]);
  });

  it("does nothing outside the phone apps, or when nothing was ever exported", async () => {
    const web = mockDeps({ isNativePlatform: () => false });
    await removeOldExports(web);
    expect(web.filesystem.readdir).not.toHaveBeenCalled();
    const phone = mockDeps();
    vi.mocked(phone.filesystem.readdir).mockRejectedValue(new Error("does not exist"));
    await expect(removeOldExports(phone)).resolves.toBeUndefined();
  });
});
