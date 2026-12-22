import { describe, expect, it, vi } from "vitest";
import { saveWavBlob, suggestSealedName } from "../src/lib/save-wav";

describe("saveWavBlob", () => {
  it("uses the desktop bridge when present", async () => {
    const desktop = {
      saveWavFile: vi.fn().mockResolvedValue(true),
    };
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" });
    const result = await saveWavBlob(blob, "out.wav", desktop);
    expect(result).toBe("saved");
    expect(desktop.saveWavFile).toHaveBeenCalledOnce();
    const [, bytes] = desktop.saveWavFile.mock.calls[0]!;
    expect(bytes).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(bytes as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("returns cancelled when the desktop save dialog is dismissed", async () => {
    const desktop = {
      saveWavFile: vi.fn().mockResolvedValue(false),
    };
    const blob = new Blob([new Uint8Array([0])], { type: "audio/wav" });
    const result = await saveWavBlob(blob, "out.wav", desktop);
    expect(result).toBe("cancelled");
  });

  it("throws in non-browser environments without a desktop bridge", async () => {
    const blob = new Blob([new Uint8Array([9])], { type: "audio/wav" });
    if (typeof document !== "undefined") {
      return;
    }
    await expect(saveWavBlob(blob, "fallback.wav", null)).rejects.toThrow(
      /No save destination/,
    );
  });
});
describe("suggestSealedName", () => {
  it("keeps the song's name without revealing Songseal or matching the original", () => {
    expect(suggestSealedName("My Song.mp3")).toBe("My Song.wav");
    expect(suggestSealedName("My Song.WAV")).toBe("My Song (1).wav");
    expect(suggestSealedName("Demo track")).toBe("Demo track.wav");
    expect(suggestSealedName("")).toBe("song.wav");
  });
});
