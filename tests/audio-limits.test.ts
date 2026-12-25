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

  const box = (type: string, ...parts: Uint8Array[]) => {
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  /** A sound description that ends right after its channel count, unless given more. */
  const entry = (channels: number, more = 0) => {
    const body = Buffer.alloc(18 + more);
    body.writeUInt16BE(channels, 16);
    return box("mp4a", body);
  };
  const track = (...entries: Uint8Array[]) => box("trak", box("mdia", box("minf", box("stbl", box("stsd", Buffer.alloc(8), ...entries)))));
  const mp4 = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat([box("ftyp"), ...parts]));

  it("counts the channels of every MP4 track, up to the last byte", () => {
    expect(declaredChannels(mp4(box("moov", track(entry(2, 10)), track(entry(6, 10)))))).toBe(6);
    expect(declaredChannels(mp4(box("moov", track(entry(2)), track(entry(6)))))).toBe(6);
  });

  it("trusts no count from an MP4 with too many boxes to look through", () => {
    // ftyp, and for each track moov, trak, mdia, minf, stbl, stsd and mp4a.
    const first = box("moov", track(entry(1)));
    const last = box("moov", track(entry(8)));
    const filler = (count: number) => Buffer.concat(Array.from({ length: count }, () => box("free")));
    expect(declaredChannels(mp4(first, filler(100_000 - 15), last))).toBe(8);
    // A mono track in plain sight must not hide a larger one behind the limit.
    for (const extra of [1, 2, 7, 8, 100]) expect(declaredChannels(mp4(first, filler(100_000 - 15 + extra), last)), `${extra}`).toBeNull();
  });

  it("stops at an MP4 box of an impossible size instead of guessing where the next one is", () => {
    for (const size of [2, 4, 7]) {
      const broken = Buffer.concat([Buffer.from([0, 0, 0, size]), Buffer.alloc(size - 4 > 0 ? size - 4 : 0), entry(1)]);
      expect(declaredChannels(mp4(box("moov", track(broken)))), `${size}`).toBeNull();
    }
  });

  it("finds the tracks of a WebM after an element whose size begins like an unknown one", () => {
    // 0x7f01 is 16,129 bytes. Only 0x7fff means unknown.
    const filler = Buffer.concat([Buffer.from([0xec, 0x7f, 0x01]), Buffer.alloc(0x3f01)]);
    const tracks = Buffer.from([0x16, 0x54, 0xae, 0x6b, 0x87, 0xae, 0x85, 0xe1, 0x83, 0x9f, 0x81, 0x06]);
    const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 0xff]), filler, tracks]);
    expect(declaredChannels(new Uint8Array(webm))).toBe(6);
  });

  describe("with a stand-in for the browser's decoder", () => {
    const FRAMES = 65_536 * 2 + 1;
    const yields = vi.fn();

    function stubDecoder(duration: number) {
      const decodeAudioData = vi.fn(async () => ({
        length: FRAMES,
        numberOfChannels: 1,
        sampleRate: 48_000,
        getChannelData: () => new Float32Array(FRAMES).fill(1),
      }));
      vi.stubGlobal("AudioContext", class {
        sampleRate = 48_000;
        decodeAudioData = decodeAudioData;
        close = async () => {};
      });
      vi.stubGlobal("document", {
        createElement: () => ({
          duration,
          set src(_: string) {
            queueMicrotask(() => (this as { onloadedmetadata?: () => void }).onloadedmetadata?.());
          },
          removeAttribute() {},
        }),
      });
      vi.stubGlobal("setTimeout", (run: () => void, delay: number) => {
        if (delay > 0) return;
        yields();
        queueMicrotask(run);
      });
      return decodeAudioData;
    }

    it("lets the window respond now and then, not after every sample, which would take hours", async () => {
      yields.mockClear();
      stubDecoder(3);
      const { samples } = await decodeAudioFile(new File([new Uint8Array(readFileSync("tests/fixtures/import/tone.mp3"))], "song.mp3"));
      expect(samples).toHaveLength(FRAMES);
      expect(samples.every((sample) => sample === 32_767)).toBe(true);
      expect(yields).toHaveBeenCalledTimes(2);
    });

    it("allows a song of unknown channels up to the length that eight would allow, and no more", async () => {
      const longest = MAX_SAMPLE_COUNT / 8 / 48_000;
      const unknown = new File([new Uint8Array(64)], "song.xyz");
      stubDecoder(longest);
      await expect(decodeAudioFile(unknown)).resolves.toMatchObject({ channels: 1 });
      const decode = stubDecoder(longest + 1 / 48_000);
      await expect(decodeAudioFile(unknown)).rejects.toThrow("how many channels");
      expect(decode).not.toHaveBeenCalled();
    });
  });
});
