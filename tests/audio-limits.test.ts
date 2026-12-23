import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeAudioFile, decodeEncodedWav } from "../src/lib/audio-decode";
import { readFileSync } from "node:fs";
import { declaredChannels, maxAudioFileBytes } from "../src/lib/audio-limits";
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
    const file = new File([new Uint8Array(readFileSync("tests/fixtures/import/tone.mp3"))], "song.mp3");
    const eightChannels = new Uint8Array(64);
    eightChannels.set([0x66, 0x4c, 0x61, 0x43]);
    eightChannels[20] = 7 << 1;
    // Eight minutes. Its tracks say two channels.
    const webm = new Uint8Array([
      0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 0xff,
      0x16, 0x54, 0xae, 0x6b, 0x87, 0xae, 0x85, 0xe1, 0x83, 0x9f, 0x81, 0x02,
    ]);
    const unknown = new File([new Uint8Array(64)], "song.xyz");
    // Fifty minutes is too long with eight channels, and an unknown length could be anything.
    for (const [song, length, reason] of [
      [file, 36_000, "too long"],
      [new File([eightChannels], "song.flac"), 3_000, "too long"],
      [new File([webm], "song.webm"), Infinity, "does not say how long"],
      [unknown, NaN, "does not say how long"],
      [unknown, 480, "how many channels"],
    ] as const) {
      duration = length;
      await expect(decodeAudioFile(song)).rejects.toThrow(reason);
    }
    expect(decodeAudioData).not.toHaveBeenCalled();
    decodeAudioData.mockResolvedValue({ length: 1, numberOfChannels: 2, sampleRate: 48_000, getChannelData: () => [0] });
    duration = 480;
    const padded = new File([new Uint8Array(300), file], "padded.mp3");
    const oggFlac = new Uint8Array(100);
    oggFlac.set(Buffer.from("OggS"));
    oggFlac.set(Buffer.from("\x7fFLAC\x01\0\0\x01fLaC", "latin1"), 28);
    oggFlac[28 + 29] = 1 << 1;
    for (const song of [new File([webm], "song.webm"), padded, new File([oggFlac], "song.oga")]) {
      expect((await decodeAudioFile(song)).channels, song.name).toBe(2);
    }
    decodeAudioData.mockClear();
    duration = NaN;
    decodeAudioData.mockResolvedValue({ length: MAX_SAMPLE_COUNT, numberOfChannels: 2 });
    await expect(decodeAudioFile(file)).rejects.toThrow("too long");
    expect(decodeAudioData).toHaveBeenCalledOnce();
  });

  it("does not mistake a title for a sound track", () => {
    const song = Buffer.from(readFileSync("tests/fixtures/import/tone.m4a"));
    const title = Buffer.from("\0\0\0\x28udtaOpus 27 No. 2, Adagio sostenuto   ", "latin1");
    title.writeUInt32BE(title.length);
    const moov = song.indexOf("moov") - 4;
    const end = moov + song.readUInt32BE(moov);
    const titled = Buffer.concat([song.subarray(0, end), title, song.subarray(end)]);
    titled.writeUInt32BE(end - moov + title.length, moov);
    expect(declaredChannels(new Uint8Array(titled))).toBe(2);
  });

  it("does not read through a huge file to find the channel count", () => {
    let started = performance.now();
    const zeros = new Uint8Array(400 * 1024 * 1024);
    expect(declaredChannels(zeros)).toBeNull();
    zeros.set([0x1a, 0x45, 0xdf, 0xa3, 0x80]);
    expect(declaredChannels(zeros)).toBeNull();
    const boxes = new Uint8Array(64 * 1024 * 1024);
    boxes.set(Buffer.from("\0\0\0\x08ftyp", "latin1"));
    for (let at = 8; at < boxes.length; at += 8) boxes[at + 3] = 8;
    started = performance.now();
    expect(declaredChannels(boxes)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("reads the channel count of every format on offer", () => {
    for (const type of ["mp3", "flac", "ogg", "m4a"]) {
      expect(declaredChannels(new Uint8Array(readFileSync(`tests/fixtures/import/tone.${type}`))), type).toBe(2);
    }
  });
});
