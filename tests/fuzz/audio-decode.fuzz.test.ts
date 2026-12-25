import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeAudioFile } from "../../src/lib/audio-decode";
import { declaredChannels, isWebm } from "../../src/lib/audio-limits";
import { measureSong } from "../../src/lib/audio-length";
import { effectiveSampleLimit, MAX_SAMPLE_COUNT, MOBILE_MAX_SAMPLE_COUNT } from "../../src/lib/stego";
import { floatToInt16 } from "../../src/lib/wav";
import { FUZZ_TIMEOUT, runs } from "./config";

afterEach(() => vi.unstubAllGlobals());

const songs = ["mp3", "flac", "ogg", "m4a"].map((type) => new Uint8Array(readFileSync(`tests/fixtures/import/tone.${type}`)));
const webm = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 0xff, 0x16, 0x54, 0xae, 0x6b, 0x87, 0xae, 0x85, 0xe1, 0x83, 0x9f, 0x81, 0x02]);
/** A song with a few bytes changed, or a file of no known kind. */
const file = fc.oneof(
  { weight: 4, arbitrary: fc.tuple(fc.constantFrom(...songs, webm), fc.array(fc.tuple(fc.nat(60), fc.nat(255)), { maxLength: 3 })).map(([song, edits]) => {
    const out = song.slice();
    for (const [at, byte] of edits) if (at < out.length) out[at] = byte;
    return out;
  }) },
  fc.uint8Array({ maxLength: 100 }),
);
const duration = fc.oneof(
  fc.double({ min: 0, max: 5, noNaN: true }),
  fc.double({ min: 0, max: 5000, noNaN: true }),
  fc.constantFrom(NaN, Infinity, -1, 0, 1e300, MAX_SAMPLE_COUNT / 2 / 44_100, MOBILE_MAX_SAMPLE_COUNT / 2 / 44_100),
);
/** What the browser's decoder returns, which need not agree with the header or the length it gave before. */
const decoded = fc.oneof(
  { weight: 3, arbitrary: fc.record({ length: fc.nat(40), channels: fc.integer({ min: 1, max: 8 }) }) },
  fc.record({ length: fc.constantFrom(MAX_SAMPLE_COUNT, 2 ** 31), channels: fc.integer({ min: 2, max: 8 }) }),
);
const sound = (channel: number, frame: number) => Math.sin(channel * 7 + frame) * 1.2;

describe("fuzzing the import of compressed songs", () => {
  it("decodes only songs known to fit, gives back exactly what was decoded, and otherwise refuses with a reason", async () => {
    let known = 0;
    let rate = 0;
    let song = { length: 0, channels: 1 };
    let decodes = 0;
    let open = 0;
    vi.stubGlobal("AudioContext", class {
      sampleRate = rate;
      constructor() {
        open += 1;
      }
      async decodeAudioData() {
        decodes += 1;
        const { length, channels } = song;
        return {
          length,
          numberOfChannels: channels,
          sampleRate: rate,
          getChannelData: (channel: number) => Float32Array.from({ length }, (_, frame) => sound(channel, frame)),
        };
      }
      async close() {
        open -= 1;
      }
    });
    vi.stubGlobal("document", {
      createElement: () => ({
        get duration() {
          return known;
        },
        set src(_: string) {
          queueMicrotask(() => (this as { onloadedmetadata?: () => void }).onloadedmetadata?.());
        },
        removeAttribute() {},
      }),
    });

    await fc.assert(
      fc.property(file, duration, fc.constantFrom(8000, 44_100, 48_000, 192_000), decoded, fc.boolean(), async (bytes, seconds, sampleRate, result, phone) => {
        vi.stubGlobal("window", phone ? { Capacitor: { isNativePlatform: () => true } } : {});
        [known, rate, song, decodes] = [seconds, sampleRate, result, 0];
        const limit = effectiveSampleLimit();
        const channels = declaredChannels(bytes);
        const finite = Number.isFinite(seconds);
        const held = measureSong(bytes, () => false)?.seconds ?? -Infinity;
        const said = finite ? seconds : bytes.length / 16_000;
        const frames = Math.floor((held > said * 1.02 + 1 ? held : said) * sampleRate);
        const fits = frames >= 0 && frames * (channels ?? 8) <= limit && (finite || (channels !== null && !isWebm(bytes)));
        const fitsDecoded = result.length * result.channels <= limit;
        try {
          const audio = await decodeAudioFile(new File([bytes as BlobPart], "song"));
          expect(fits && fitsDecoded).toBe(true);
          expect([audio.sampleRate, audio.channels, audio.samples.length]).toEqual([sampleRate, result.channels, result.length * result.channels]);
          audio.samples.forEach((sample, i) => {
            const [frame, channel] = [Math.floor(i / result.channels), i % result.channels];
            expect(sample).toBe(floatToInt16(Math.fround(sound(channel, frame))));
          });
        } catch (error) {
          if (fits && fitsDecoded) throw error;
          expect((error as Error).message).toMatch(/too long|does not say how long|how many channels|could not be read/);
        }
        expect(decodes).toBe(fits ? 1 : 0);
        expect(open).toBe(0);
      }),
      runs(700),
    );
  }, FUZZ_TIMEOUT);
});
