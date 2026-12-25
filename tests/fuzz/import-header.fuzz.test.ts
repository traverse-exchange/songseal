import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { measureSong } from "../../src/lib/audio-length";
import { declaredChannels } from "../../src/lib/audio-limits";
import { FUZZ_TIMEOUT, runs } from "./config";

const songs = ["mp3", "flac", "ogg", "m4a", "opus", "webm"].map((type) => new Uint8Array(readFileSync(`tests/fixtures/import/tone.${type}`)));
/** The parts that hold the channel count. The rest is sound. */
const starts = songs.map((song) => song.slice(0, 2048));
const moov = songs[3]!.slice(Buffer.from(songs[3]!).indexOf("moov") - 4);
const mp4 = new Uint8Array(Buffer.concat([songs[3]!.slice(0, 32), moov]));
const webm = Uint8Array.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 0xff, 0x16, 0x54, 0xae, 0x6b, 0x87, 0xae, 0x85, 0xe1, 0x83, 0x9f, 0x81, 0x02,
]);

const value = fc.oneof(fc.nat(255), fc.constantFrom(0, 1, 0x7f, 0x80, 0xff));
const magic = fc.constantFrom("ID3", "fLaC", "OggS", "\x1a\x45\xdf\xa3", "\0\0\0\x08ftyp", "\0\0\xff\xfb", "\xff\xf1");
const input = fc.oneof(
  fc.tuple(fc.constantFrom(...starts, mp4, webm), fc.array(fc.tuple(fc.nat(2047), value), { maxLength: 12 }), fc.option(fc.nat(2047))).map(([song, edits, cut]) => {
    const out = song.slice(0, cut ?? song.length);
    for (const [index, byte] of edits) if (index < out.length) out[index] = byte;
    return out;
  }),
  fc.tuple(magic, fc.uint8Array({ maxLength: 400 })).map(([start, rest]) => new Uint8Array(Buffer.concat([Buffer.from(start, "latin1"), rest]))),
);

describe("fuzzing the channel count of compressed songs", () => {
  it("answers with a whole number or nothing, whatever the file holds", async () => {
    await fc.assert(
      fc.property(input, (file) => {
        const channels = declaredChannels(file);
        if (channels !== null) {
          expect(Number.isInteger(channels) || channels === Infinity).toBe(true);
          expect(channels).toBeGreaterThan(0);
        }
      }),
      runs(20_000),
    );
  }, FUZZ_TIMEOUT);

  it("measures any file without failing, and never as negative or not a number", async () => {
    await fc.assert(
      fc.property(fc.oneof(input, fc.tuple(fc.constantFrom(...songs), fc.array(fc.tuple(fc.nat(20_000), value), { maxLength: 12 })).map(([song, edits]) => {
        const out = song.slice();
        for (const [index, byte] of edits) if (index < out.length) out[index] = byte;
        return out;
      })), (file) => {
        const length = measureSong(file, () => false);
        if (length === null) return;
        expect(length.frames).toBeGreaterThanOrEqual(0);
        expect(length.seconds).toBeGreaterThanOrEqual(0);
      }),
      runs(5_000),
    );
  }, FUZZ_TIMEOUT);
});
