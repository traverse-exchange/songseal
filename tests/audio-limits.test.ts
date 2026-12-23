import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeAudioFile, decodeEncodedWav } from "../src/lib/audio-decode";
import { maxAudioFileBytes } from "../src/lib/audio-limits";
import { MAX_SAMPLE_COUNT, StegoError } from "../src/lib/stego";
import { encodeWav, parseWav } from "../src/lib/wav";
import { decryptWithWorkerOrMain } from "../src/lib/worker-client";

afterEach(() => vi.unstubAllGlobals());

/** Claims a size without using any memory, and fails the test if it is read. */
function hugeFile(size: number): File {
  const file = new File([], "huge.wav");
  Object.defineProperty(file, "size", { value: size });
  file.arrayBuffer = () => Promise.reject(new Error("the file was read"));
  return file;
}

describe("limits on what is read into memory", () => {
  it("refuses an oversized file before reading it", async () => {
    const file = hugeFile(maxAudioFileBytes() + 1);
    await expect(decodeAudioFile(file)).rejects.toThrow("too large");
    await expect(decodeEncodedWav(file)).rejects.toThrow("too large");
    await expect(decryptWithWorkerOrMain(file, "password")).rejects.toThrow("too large");
  });

  it("asks about the sample count before setting memory aside", () => {
    const wav = encodeWav({ sampleRate: 8000, channels: 2, samples: new Int16Array(4000) });
    const check = vi.fn(() => {
      throw new StegoError("CAPACITY", "too long");
    });
    expect(() => parseWav(wav, check)).toThrow("too long");
    expect(check).toHaveBeenCalledWith(4000);
  });

  it("refuses hours of compressed audio without decoding it", async () => {
    const decodeAudioData = vi.fn();
    vi.stubGlobal("AudioContext", class {
      sampleRate = 48_000;
      decodeAudioData = decodeAudioData;
      close = async () => {};
    });
    let duration = 0;
    vi.stubGlobal("document", {
      createElement: () => ({
        get duration() {
          return duration;
        },
        set src(_: string) {
          queueMicrotask(() => (this as { onloadedmetadata?: () => void }).onloadedmetadata?.());
        },
        removeAttribute() {},
      }),
    });
    const file = new File([new Uint8Array(64)], "ten-hours.mp3");
    duration = 36_000;
    await expect(decodeAudioFile(file)).rejects.toThrow("too long");
    expect(decodeAudioData).not.toHaveBeenCalled();
    duration = 1;
    decodeAudioData.mockResolvedValue({ length: MAX_SAMPLE_COUNT, numberOfChannels: 2 });
    await expect(decodeAudioFile(file)).rejects.toThrow("too long");
  });
});
