import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeAudioFile } from "../src/lib/audio-decode";
import { measureSong, type SongLength } from "../src/lib/audio-length";
import { declaredChannels } from "../src/lib/audio-limits";

afterEach(() => vi.unstubAllGlobals());

const song = (type: string) => new Uint8Array(readFileSync(`tests/fixtures/import/tone.${type}`));
const never = () => false;
const join = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

/** A browser that believes every header, as real ones do, and decodes when the test says so. */
function stubBrowser(duration: number) {
  const waiting: (() => void)[] = [];
  const decodeAudioData = vi.fn(
    () =>
      new Promise((resolve) =>
        waiting.push(() => resolve({ length: 1, numberOfChannels: 2, sampleRate: 48_000, getChannelData: () => [0] })),
      ),
  );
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
  return { decodeAudioData, finish: () => waiting.shift()?.() };
}

describe("the length of the sound a file really holds", () => {
  const seconds = measureSong(song("flac"), never)!.seconds;

  it.each(["mp3", "ogg", "m4a", "opus", "webm"])("agrees with the same song as FLAC: %s", (type) => {
    expect(Math.abs(measureSong(song(type), never)!.seconds - seconds)).toBeLessThan(0.12);
  });

  it("counts sound the header does not mention", () => {
    const flac = song("flac");
    flac[21]! &= 0xf0;
    flac.set([0, 0, 0, 1], 22);
    expect(measureSong(flac, never)!.seconds).toBe(seconds);
    // The first frame of this MP3 holds the number of frames.
    const mp3 = song("mp3");
    const info = Math.max(Buffer.from(mp3).indexOf("Info"), Buffer.from(mp3).indexOf("Xing"));
    const before = measureSong(mp3, never)!.seconds;
    mp3.set([0, 0, 0, 1], info + 8);
    expect(measureSong(mp3, never)!.seconds).toBe(before);
    const m4a = song("m4a");
    for (const box of ["mvhd", "mdhd"]) m4a.set([0, 0, 0, 1], Buffer.from(m4a).indexOf(box) + 20);
    expect(measureSong(m4a, never)!.seconds).toBeCloseTo(measureSong(song("m4a"), never)!.seconds, 9);
  });

  it("adds up songs joined end to end", () => {
    for (const type of ["mp3", "ogg", "opus"]) {
      const once = measureSong(song(type), never)!.seconds;
      expect(measureSong(join(song(type), song(type)), never)!.seconds, type).toBeCloseTo(once * 2, 6);
    }
  });

  it("stops counting once the song is too long", () => {
    const flac = song("flac");
    const long = join(flac, ...Array.from({ length: 50 }, () => flac.subarray(42)));
    const tooLong = vi.fn(({ seconds: total }: SongLength) => total > seconds * 2);
    expect(measureSong(long, tooLong)!.seconds).toBeLessThan(seconds * 3);
  });

  // The longest stereo song at 48 kHz is 1,653 seconds.
  it.each([3, 0, 1650])("refuses an hour of sound that claims to be %i seconds, before decoding it", async (claimed) => {
    const { decodeAudioData } = stubBrowser(claimed);
    const flac = song("flac");
    const times = Math.ceil(3600 / seconds);
    const hostile = join(flac, ...Array.from({ length: times }, () => flac.subarray(42)));
    await expect(decodeAudioFile(new File([hostile as BlobPart], "short.flac"))).rejects.toThrow("too long");
    expect(decodeAudioData).not.toHaveBeenCalled();
  });

  it("copes with a file nested as deeply as it can be", () => {
    const depth = 90_000;
    const boxes = Buffer.alloc(depth * 8 + 8);
    boxes.write("\0\0\0\x08ftyp", "latin1");
    for (let i = 0; i < depth; i++) {
      boxes.writeUInt32BE((depth - i) * 8, 8 + i * 8);
      boxes.write("moov", 12 + i * 8, "latin1");
    }
    const mp4 = new Uint8Array(boxes);
    const tracks = new Uint8Array(4_000_000);
    tracks.set([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 0xff, 0x16, 0x54, 0xae, 0x6b, 0xff]);
    for (let at = 15; at + 1 < tracks.length; at += 2) tracks.set([0xae, 0xff], at);
    const tags = new Uint8Array(1_000_000);
    for (let at = 0; at + 3 <= tags.length; at += 10) tags.set([0x49, 0x44, 0x33], at);
    for (const file of [mp4, tracks, tags]) {
      expect(declaredChannels(file)).toBeNull();
      expect(measureSong(file, never)).toBeNull();
    }
  });
});

/** 0.4 seconds each, and the samples that ffmpeg decodes, plus the frame an MP3 uses to say how long it is. */
const KINDS: [string, number, number][] = [
  ["aac.m4a", 14_336, 32_000],
  ["adts.aac", 11_264, 24_000],
  ["alac.m4a", 5 * 4096, 48_000],
  ["flac.mp4", 5 * 4608, 48_000],
  ["flac.oga", 17_640, 44_100],
  ["flac11.flac", 4_400, 11_000],
  ["flac96.flac", 38_400, 96_000],
  ["odd.flac", 2_940, 7_350],
  ["fragments.m4a", 19_456, 44_100],
  ["mp3.mp4", 19_584, 44_100],
  ["mpeg1-layer2.mp2", 18_432, 44_100],
  ["mpeg2.mp3", 10_368 + 576, 22_050],
  ["mpeg25.mp3", 5_760 + 576, 11_025],
  ["opus2.5.opus", 19_320, 48_000],
  ["opus60.webm", 20_160, 48_000],
];

describe("counting every kind of song", () => {
  const kind = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/length/${name}`));
  const at = (bytes: Uint8Array, words: string) => Buffer.from(bytes).indexOf(words, 0, "latin1");

  it.each(KINDS)("%s", (name, frames, rate) => {
    const length = measureSong(kind(name), never)!;
    expect(length.frames).toBe(frames);
    expect(length.seconds).toBeCloseTo(frames / rate, 9);
  });

  it.each(["bursts.ogg", "bursts.webm"])("tells short Vorbis blocks from long ones: %s", (name) => {
    // ffmpeg decodes 18,240 samples. The first and last blocks are only partly heard, and a long one is 1,024.
    const { frames } = measureSong(kind(name), never)!;
    expect(frames).toBeGreaterThanOrEqual(18_240);
    expect(frames).toBeLessThan(18_240 + 1_024);
  });

  it.each([
    // The first three bytes, the size of the frame, and its samples and rate, from the MPEG tables.
    ["MPEG 1 layer 3, 128 kbit/s", [0xff, 0xfb, 0x90], 417, 1152, 44_100],
    ["the same with a byte of padding", [0xff, 0xfb, 0x92], 418, 1152, 44_100],
    ["MPEG 1 layer 3, 320 kbit/s", [0xff, 0xfb, 0xe4], 960, 1152, 48_000],
    ["MPEG 1 layer 2, 384 kbit/s", [0xff, 0xfd, 0xe8], 1728, 1152, 32_000],
    ["MPEG 1 layer 1, 448 kbit/s", [0xff, 0xff, 0xe4], 448, 384, 48_000],
    ["MPEG 1 layer 1, 384 kbit/s", [0xff, 0xff, 0xc0], 416, 384, 44_100],
    ["the same with four bytes of padding", [0xff, 0xff, 0xe6], 452, 384, 48_000],
    ["MPEG 2 layer 3, 64 kbit/s", [0xff, 0xf3, 0x80], 208, 576, 22_050],
    ["MPEG 2 layer 2, 160 kbit/s", [0xff, 0xf5, 0xe4], 960, 1152, 24_000],
    ["MPEG 2 layer 1, 256 kbit/s", [0xff, 0xf7, 0xe4], 512, 384, 24_000],
    ["MPEG 2.5 layer 3, 8 kbit/s", [0xff, 0xe3, 0x18], 72, 576, 8_000],
    ["raw AAC", [0xff, 0xf1, 0x50, 0x80, 0x0c, 0x80, 0xfc], 100, 1024, 44_100],
    ["raw AAC with four blocks in a frame", [0xff, 0xf1, 0x50, 0x80, 0x0c, 0x80, 0xff], 100, 4096, 44_100],
    ["the smallest raw AAC", [0xff, 0xf1, 0x50, 0x80, 0x00, 0xe0, 0xfc], 7, 1024, 44_100],
  ] as const)("steps over whole frames: %s", (_name, start, size, frames, rate) => {
    // Every other byte looks like the start of a frame, so a step of the wrong size counts too many.
    const frame = new Uint8Array(size).map((_, i) => [0xff, 0xfb, 0x90, 0x00][i % 4]!);
    frame.set(start);
    const length = measureSong(join(frame, frame, frame), never)!;
    expect(length.frames).toBe(frames * 3);
    expect(length.seconds).toBeCloseTo((frames * 3) / rate, 9);
  });

  it.each([
    ["no such version", [0xff, 0xeb, 0x90]],
    ["no such layer", [0xff, 0xf9 & 0xe9, 0x90]],
    ["no such rate", [0xff, 0xfb, 0x9c]],
    ["no such bit rate", [0xff, 0xfb, 0xf0]],
    ["raw AAC with no such rate", [0xff, 0xf1, 0x7c, 0x80, 0x0c, 0x80, 0xfc]],
    ["raw AAC smaller than its own header", [0xff, 0xf1, 0x50, 0x80, 0x00, 0xc0, 0xfc]],
    ["not the start of a frame", [0xff, 0x1b, 0x90]],
  ] as const)("does not count what no decoder would play: %s", (_name, start) => {
    const real = [0xff, 0xfb, 0x90, 0x00];
    expect(measureSong(join(Uint8Array.from(real), new Uint8Array(500), Uint8Array.from(start), new Uint8Array(20)), never)!.frames).toBe(1152);
  });

  it("takes nothing else for an MP3", () => {
    expect(measureSong(Uint8Array.from([0xff, 0x1b, 0x90, 0x00, 0xff, 0xfb, 0x90, 0x00]), never)).toBeNull();
  });

  it("looks right after a frame that leaves out its bit rate", () => {
    const free = [0xff, 0xfb, 0x00, 0x00];
    expect(measureSong(Uint8Array.from([...free, ...free, ...free]), never)!.frames).toBe(3 * 1152);
  });

  const crc8 = (bytes: number[]) => bytes.reduce((crc, byte) => {
    let next = crc ^ byte;
    for (let i = 0; i < 8; i++) next = (next << 1) ^ (next & 0x80 ? 0x107 : 0);
    return next;
  }, 0);
  /** A FLAC file at 44.1 kHz whose only frame has this header, with its check value unless told otherwise. */
  const flac = (header: number[], check = crc8(header)) => {
    const file = new Uint8Array(42 + header.length + 1);
    file.set([0x66, 0x4c, 0x61, 0x43]);
    file.set([0x0a, 0xc4, 0x40], 18);
    file.set([...header, check], 42);
    return file;
  };

  it.each([
    ["192 samples, rate from the start of the file", [0xff, 0xf8, 0x10, 0x00, 0x00], 192, 44_100],
    ["576 samples", [0xff, 0xf8, 0x29, 0x00, 0x00], 576, 44_100],
    ["4,608 samples", [0xff, 0xf8, 0x5a, 0x00, 0x00], 4_608, 48_000],
    ["256 samples", [0xff, 0xf8, 0x84, 0x00, 0x00], 256, 8_000],
    ["32,768 samples", [0xff, 0xf9, 0xf1, 0x00, 0x00], 32_768, 88_200],
    ["a size in one byte", [0xff, 0xf8, 0x69, 0x00, 0x00, 0x63], 100, 44_100],
    ["a size in two bytes", [0xff, 0xf8, 0x79, 0x00, 0x00, 0xff, 0xff], 65_536, 44_100],
    ["a rate in thousands", [0xff, 0xf8, 0x8c, 0x00, 0x00, 0x0c], 256, 12_000],
    ["a rate in ones", [0xff, 0xf8, 0x8d, 0x00, 0x00, 0x30, 0x39], 256, 12_345],
    ["a rate in tens", [0xff, 0xf8, 0x8e, 0x00, 0x00, 0x30, 0x39], 256, 123_450],
    ["a frame number of three bytes", [0xff, 0xf8, 0x89, 0x00, 0xe1, 0x80, 0x80], 256, 44_100],
  ])("reads a FLAC frame: %s", (_name, header, frames, rate) => {
    const length = measureSong(flac(header), never)!;
    expect(length.frames).toBe(frames);
    expect(length.seconds).toBeCloseTo(frames / rate, 9);
  });

  it("counts only real FLAC frames", () => {
    const good = [0xff, 0xf8, 0x89, 0x00, 0x00];
    expect(measureSong(flac(good, crc8(good) ^ 1), never)!.frames).toBe(0);
    for (const header of [[0xff, 0xf8, 0x09, 0x00, 0x00], [0xff, 0xf8, 0x8f, 0x00, 0x00], [0xff, 0xf0, 0x89, 0x00, 0x00]]) {
      expect(measureSong(flac(header), never)!.frames).toBe(0);
    }
  });

  /** One Ogg page. Packets of 255 bytes or more take several lengths, and one that goes on ends in 255. */
  const page = (flags: number, id: number, packets: Uint8Array[], goesOn = false) => {
    const lengths = packets.flatMap((packet, i) => {
      const full = Array<number>(Math.floor(packet.length / 255)).fill(255);
      return goesOn && i === packets.length - 1 ? full : [...full, packet.length % 255];
    });
    const head = Buffer.alloc(27);
    head.write("OggS");
    head[5] = flags;
    head.writeUInt32BE(id, 14);
    head[26] = lengths.length;
    return join(head, Uint8Array.from(lengths), ...packets);
  };
  const opusStart = (id = 1) => join(page(2, id, [new Uint8Array(Buffer.from("OpusHead"))]), page(0, id, [new Uint8Array(Buffer.from("OpusTags"))]));
  const packet = (...bytes: number[]) => Uint8Array.from(bytes);

  it("knows the length of every kind of Opus packet", () => {
    // Milliseconds for each of the 32 kinds, from RFC 6716.
    const table = [...Array(3).fill([10, 20, 40, 60]), ...Array(2).fill([10, 20]), ...Array(4).fill([2.5, 5, 10, 20])].flat() as number[];
    table.forEach((ms, config) => {
      const seconds = (...bytes: number[]) => measureSong(join(opusStart(), page(0, 1, [packet(...bytes)])), never)!.seconds * 1000;
      expect(seconds(config << 3), `kind ${config}`).toBeCloseTo(ms, 9);
      expect(seconds((config << 3) | 1)).toBeCloseTo(ms * 2, 9);
      expect(seconds((config << 3) | 2)).toBeCloseTo(ms * 2, 9);
      expect(seconds((config << 3) | 3, 0xc2)).toBeCloseTo(ms * 2, 9);
      expect(seconds((config << 3) | 3, 63)).toBeCloseTo(Math.min(ms * 63, 120), 9);
    });
  });

  it("follows Ogg packets across pages, streams and damage", () => {
    const long = new Uint8Array(510).fill(0xff);
    long[0] = 0xf8;
    const count = (...pages: Uint8Array[]) => measureSong(join(...pages), never)!.frames / 960;
    expect(count(opusStart(), page(0, 1, [packet(0xf8), packet(0xf8)]))).toBe(2);
    expect(count(opusStart(), page(0, 1, [packet(0xf8), long], true), page(1, 1, [packet(0x00), packet(0xf8)]))).toBe(3);
    // A packet whose end is missing is dropped.
    expect(count(opusStart(), page(0, 1, [long], true), page(0, 1, [packet(0xf8)]))).toBe(1);
    expect(count(opusStart(1), opusStart(2), page(0, 1, [packet(0xf8)]), page(0, 2, [packet(0xf8)]))).toBe(2);
    expect(count(opusStart(), new Uint8Array(40).fill(0x4f), page(0, 1, [packet(0xf8)]))).toBe(1);
    expect(measureSong(page(2, 1, [new Uint8Array(Buffer.from("Speex   "))]), never)).toBeNull();
  });

  it("goes by the AAC decoder's own rate", () => {
    const file = kind("aac.m4a");
    const seconds = (change: (esds: Uint8Array, settings: number) => void) => {
      const copy = file.slice();
      const esds = copy.subarray(at(copy, "esds") + 4);
      change(esds, Buffer.from(esds).indexOf(Uint8Array.from([0x05, 0x80, 0x80, 0x80])) + 5);
      return measureSong(copy, never)!.seconds;
    };
    expect(seconds(() => {})).toBeCloseTo(14_336 / 32_000, 9);
    // AAC-LC with rate number 11, which is 8 kHz.
    expect(seconds((esds, settings) => esds.set([0x15, 0x88], settings))).toBeCloseTo(14_336 / 8_000, 9);
    // The rate in full: 01010 1111 and then 24 bits.
    expect(seconds((esds, settings) => esds.set([0x57, 0x80 | (5_000 >> 17), (5_000 >> 9) & 255, (5_000 >> 1) & 255, (5_000 & 1) << 7], settings))).toBeCloseTo(14_336 / 5_000, 9);
    // A kind above 31: 11111, six bits, and then the rate number.
    expect(seconds((esds, settings) => esds.set([0xf8, 0x16, 0x00], settings))).toBeCloseTo(14_336 / 8_000, 9);
    // Without settings that make sense, the track's description is all there is.
    for (const tag of [4, 12, 30]) {
      expect(seconds((esds, settings) => {
        esds.set([0x15, 0x88], settings);
        expect(esds[tag]).toBe({ 4: 3, 12: 4, 30: 5 }[tag]);
        esds[tag] = 0x7f;
      })).toBeCloseTo(14_336 / 32_000, 9);
    }
  });

  it("counts only the sound tracks of a WebM, and stops when it is too long", () => {
    const element = (id: number[], body: Uint8Array) => join(packet(...id, 0x40 | (body.length >> 8), body.length & 255), body);
    const track = (number: number, codec: string) =>
      element([0xae], join(element([0xd7], packet(number)), element([0x86], new Uint8Array(Buffer.from(codec)))));
    const block = (number: number, ...rest: number[]) => element([0xa3], packet(0x80 | number, 0, 0, ...rest));
    const webm = (...blocks: Uint8Array[]) =>
      join(
        element([0x1a, 0x45, 0xdf, 0xa3], packet()),
        packet(0x18, 0x53, 0x80, 0x67, 0xff),
        element([0x16, 0x54, 0xae, 0x6b], join(track(5, "V_VP9"), track(6, "A_OPUS"))),
        element([0x1f, 0x43, 0xb6, 0x75], join(...blocks)),
      );
    const opus = block(6, 0, 0xf8);
    expect(measureSong(webm(opus, block(5, 0, 0xf8), opus), never)!.frames).toBe(1920);
    // Three packets in one block, and a block inside a group.
    expect(measureSong(webm(block(6, 2, 2, 0xf8)), never)!.frames).toBe(2880);
    expect(measureSong(webm(element([0xa0], element([0xa1], packet(0x86, 0, 0, 0, 0xf8)))), never)!.frames).toBe(960);
    expect(measureSong(webm(...Array.from({ length: 50 }, () => opus)), ({ frames }) => frames > 5_000)!.frames).toBeLessThan(6_000);
  });

  it("does not count pictures or an unknown kind of sound", () => {
    const file = kind("aac.m4a");
    file.set(Buffer.from("avc1"), at(file, "mp4a"));
    expect(measureSong(file, never)).toBeNull();
    const webm = kind("opus60.webm");
    webm.set(Buffer.from("A_AC3\0"), at(webm, "A_OPUS"));
    expect(measureSong(webm, never)).toBeNull();
  });
});

describe("choosing another song while one is being decoded", () => {
  const file = () => new File([song("mp3") as BlobPart], "song.mp3");
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("never decodes two songs at once, and skips one that was replaced while waiting", async () => {
    const { decodeAudioData, finish } = stubBrowser(3);
    const stops = [0, 1, 2].map(() => new AbortController());
    const results = stops.map((stop) => decodeAudioFile(file(), stop.signal).then(() => "decoded", (error) => error.name));
    await settle();
    expect(decodeAudioData).toHaveBeenCalledTimes(1);
    stops[0]!.abort();
    stops[1]!.abort();
    await settle();
    expect(decodeAudioData).toHaveBeenCalledTimes(1);
    finish();
    await settle();
    expect(decodeAudioData).toHaveBeenCalledTimes(2);
    finish();
    expect(await Promise.all(results)).toEqual(["AbortError", "AbortError", "decoded"]);
  });

  it("refuses a rate that would take far too much memory", async () => {
    const { decodeAudioData } = stubBrowser(3);
    // 655,350 Hz, the most FLAC allows, for 1,000 seconds of one channel.
    const frame = Uint8Array.from([0xff, 0xf8, 0x7e, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0]);
    let crc = 0;
    for (const byte of frame.subarray(0, 9)) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc << 1) ^ (crc & 0x80 ? 0x107 : 0);
    }
    frame[9] = crc;
    const start = song("flac").slice(0, 42);
    start[20]! &= 0xf1;
    const file = join(start, ...Array.from({ length: 10_000 }, () => frame));
    expect(measureSong(file, never)!.seconds).toBeCloseTo(1000, 0);
    await expect(decodeAudioFile(new File([file as BlobPart], "fast.flac"))).rejects.toThrow("too long");
    expect(decodeAudioData).not.toHaveBeenCalled();
  });

  it("goes on after a song that could not be decoded", async () => {
    const { decodeAudioData, finish } = stubBrowser(3);
    decodeAudioData.mockRejectedValueOnce(new Error("broken"));
    await expect(decodeAudioFile(file())).rejects.toThrow("Could not decode");
    const next = decodeAudioFile(file());
    await settle();
    finish();
    expect((await next).channels).toBe(2);
  });
});
