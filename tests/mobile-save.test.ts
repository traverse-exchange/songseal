import { describe, expect, it, vi } from "vitest";
import {
  BASE64_ENCODE_CHUNK_BYTES,
  saveVaultBackupViaCapacitor,
  saveWavViaCapacitor,
  uint8ArrayToBase64,
  type MobileSaveDeps,
} from "../src/lib/mobile-save";

describe("uint8ArrayToBase64", () => {
  it("encodes empty input", () => {
    expect(uint8ArrayToBase64(new Uint8Array(0))).toBe("");
  });

  it("matches one-shot btoa for small buffers", () => {
    const data = new Uint8Array([0, 1, 2, 250, 251, 252]);
    const direct = btoa(String.fromCharCode(...data));
    expect(uint8ArrayToBase64(data)).toBe(direct);
  });

  it("chunks large buffers without changing the result", () => {
    const data = new Uint8Array(100_000);
    for (let i = 0; i < data.length; i++) {
      data[i] = i % 256;
    }
    const withTinyChunks = uint8ArrayToBase64(data, 64);
    const withDefaultChunks = uint8ArrayToBase64(data, BASE64_ENCODE_CHUNK_BYTES);
    expect(withTinyChunks).toBe(withDefaultChunks);
    expect(withDefaultChunks.length).toBeGreaterThan(0);
  });
});

function mockDeps(overrides?: Partial<MobileSaveDeps>): MobileSaveDeps {
  return {
    isNativePlatform: () => true,
    filesystem: {
      writeFile: vi.fn().mockResolvedValue(undefined),
      getUri: vi.fn().mockResolvedValue({ uri: "file:///cache/song.wav" }),
      deleteFile: vi.fn().mockResolvedValue(undefined),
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
    expect(writeArg.data).toBe(uint8ArrayToBase64(new Uint8Array([82, 73, 70, 70])));
    expect(deps.share.share).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(deps.share.share).mock.calls[0])).not.toMatch(/songseal|encoded|sealed|password|message/i);
    expect(deps.filesystem.deleteFile).toHaveBeenCalledOnce();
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
    expect(deps.filesystem.deleteFile).toHaveBeenCalledOnce();
  });

  it("sanitizes unsafe file names", async () => {
    const deps = mockDeps();
    const blob = new Blob([new Uint8Array([0])], { type: "audio/wav" });
    await saveWavViaCapacitor(blob, 'bad/name:"test"', deps);
    const writeArg = vi.mocked(deps.filesystem.writeFile).mock.calls[0]![0];
    expect(writeArg.path).toMatch(/bad-name--test-\.wav$/);
  });
});

describe("saveVaultBackupViaCapacitor", () => {
  it("shares the backup as JSON and removes the cached copy", async () => {
    const deps = mockDeps();
    const blob = new Blob(['{"v":1}'], { type: "application/json" });
    expect(await saveVaultBackupViaCapacitor(blob, "songseal-vault-backup.json", deps)).toBe("saved");
    const written = vi.mocked(deps.filesystem.writeFile).mock.calls[0]![0];
    expect(written.path).toMatch(/songseal-vault-backup\.json$/);
    expect(atob(written.data as string)).toBe('{"v":1}');
    expect(deps.share.share).toHaveBeenCalledOnce();
    expect(deps.filesystem.deleteFile).toHaveBeenCalledOnce();
  });

  it("reports a dismissed share sheet as cancelled", async () => {
    const deps = mockDeps({ share: { share: vi.fn().mockRejectedValue(new Error("Share canceled")) } });
    const result = await saveVaultBackupViaCapacitor(new Blob(["{}"]), "backup", deps);
    expect(result).toBe("cancelled");
    expect(vi.mocked(deps.filesystem.writeFile).mock.calls[0]![0].path).toMatch(/backup\.json$/);
  });
});
