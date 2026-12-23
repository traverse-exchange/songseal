import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decodeEncodedWavBytes } from "../../src/lib/audio-decode";
import { StegoError } from "../../src/lib/stego";
import { encodeWav, floatToInt16, isWavBuffer, parseWav, wavBitsPerSample, WavError } from "../../src/lib/wav";
import { FUZZ_TIMEOUT, runs } from "./config";

const bytes = (max: number) => fc.uint8Array({ maxLength: max });
const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

interface Header {
  format: number;
  channels: number;
  rate: number;
  align: number;
  bits: number;
  extensible: boolean;
}

/** Mostly believable numbers, with extremes mixed in. */
const header: fc.Arbitrary<Header> = fc.record({
  format: fc.oneof({ weight: 6, arbitrary: fc.constantFrom(1, 3) }, fc.nat(0xffff)),
  channels: fc.oneof({ weight: 6, arbitrary: fc.integer({ min: 1, max: 8 }) }, fc.constantFrom(0, 9, 255, 65_535)),
  rate: fc.oneof(fc.constantFrom(8000, 44_100, 48_000), fc.constantFrom(0, 1, 0xffffffff)),
  align: fc.oneof(fc.nat(40), fc.constantFrom(0, 1, 65_535)),
  bits: fc.oneof({ weight: 6, arbitrary: fc.constantFrom(8, 16, 24, 32) }, fc.constantFrom(0, 1, 12, 64, 65_535)),
  extensible: fc.boolean(),
});

/** Half the headers get the block size that matches their other fields. */
const consistent = fc.tuple(header, fc.boolean()).map(([fmt, fix]) =>
  fix ? { ...fmt, align: Math.min(0xffff, fmt.channels * Math.ceil(fmt.bits / 8)) } : fmt,
);

function fmtBody(fmt: Header): Uint8Array {
  const body = new Uint8Array(fmt.extensible ? 40 : 16);
  const view = new DataView(body.buffer);
  view.setUint16(0, fmt.extensible ? 0xfffe : fmt.format, true);
  view.setUint16(2, fmt.channels, true);
  view.setUint32(4, fmt.rate, true);
  view.setUint16(12, fmt.align, true);
  view.setUint16(14, fmt.bits, true);
  if (fmt.extensible) view.setUint16(24, fmt.format, true);
  return body;
}

function chunk(id: string, body: Uint8Array, claimed = body.length): Uint8Array {
  const out = new Uint8Array(8 + body.length + (body.length & 1));
  out.set(ascii(id));
  new DataView(out.buffer).setUint32(4, claimed, true);
  out.set(body, 8);
  return out;
}

function riff(...chunks: Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat([ascii("RIFF\0\0\0\0WAVE"), ...chunks]));
}

/** The same bytes starting at an odd or even place in a larger buffer. */
function at(offset: number, file: Uint8Array): Uint8Array {
  const buffer = new Uint8Array(offset + file.length + 64).fill(0xa5);
  buffer.set(file, offset);
  return buffer.subarray(offset, offset + file.length);
}

const size = fc.oneof(fc.constantFrom(0, 1, 15, 16, 39, 40, 0x7fffffff, 0xfffffff0, 0xffffffff), fc.nat(500));
const anyChunk = fc.oneof(
  consistent.map((fmt) => chunk("fmt ", fmtBody(fmt))),
  bytes(300).map((body) => chunk("data", body)),
  fc.tuple(fc.constantFrom("fmt ", "data", "LIST", "\0\0\0\0"), bytes(80), size).map(([id, body, claimed]) => chunk(id, body, claimed)),
);

const wavLike = fc.oneof(
  fc.tuple(consistent, bytes(400)).map(([fmt, data]) => riff(chunk("fmt ", fmtBody(fmt)), chunk("data", data))),
  fc.array(anyChunk, { maxLength: 6 }).map((chunks) => riff(...chunks)),
  bytes(200).map((body) => riff(body)),
  bytes(200),
);

/** Damage at the byte level, as a bad copy or an attacker would do. */
const damaged = fc
  .tuple(wavLike, fc.array(fc.tuple(fc.nat(500), fc.nat(255)), { maxLength: 4 }), fc.option(fc.nat(500)), fc.nat(3))
  .map(([file, edits, cut, offset]) => {
    const out = file.slice(0, cut ?? file.length);
    for (const [index, value] of edits) if (index < out.length) out[index] = value;
    return at(offset, out);
  });

/** Decodes one sample the slow, obvious way, from a copy of the data chunk only. */
function expectedSample(data: Uint8Array, start: number, fmt: Header): number {
  const view = new DataView(data.buffer, data.byteOffset + start, fmt.bits / 8);
  if (fmt.format === 3) return floatToInt16(view.getFloat32(0, true));
  if (fmt.bits === 8) return (view.getUint8(0) - 128) * 256;
  return view.getInt16(fmt.bits / 8 - 2, true);
}

describe("fuzzing the WAV reader", () => {
  it("answers any bytes with audio or a clear refusal, and never uses more memory than the file justifies", async () => {
    await fc.assert(
      fc.property(damaged, (file) => {
        let asked = 0;
        try {
          const audio = parseWav(file, (count) => {
            asked = count;
            // Every sample takes at least one byte of the file.
            expect(count).toBeLessThanOrEqual(file.length);
          });
          expect(audio.samples.length).toBe(asked);
          expect(audio.channels).toBeGreaterThanOrEqual(1);
          expect(audio.channels).toBeLessThanOrEqual(8);
          expect(audio.sampleRate).toBeGreaterThan(0);
        } catch (error) {
          if (!(error instanceof WavError)) throw error;
        }
      }),
      runs(20_000),
    );
  }, FUZZ_TIMEOUT);

  it("decodes every supported kind exactly, at any place in memory, and reads only the sound", async () => {
    const kinds = fc.constantFrom([1, 8], [1, 16], [1, 24], [1, 32], [3, 32]);
    await fc.assert(
      fc.property(kinds, fc.integer({ min: 1, max: 8 }), fc.nat(12), fc.boolean(), bytes(400), fc.nat(3), fc.boolean(),
        ([format, bits], channels, padding, extensible, data, offset, truncated) => {
          const width = bits! / 8;
          const fmt: Header = { format: format!, bits: bits!, channels, rate: 44_100, align: channels * width + padding, extensible };
          const file = riff(chunk("fmt ", fmtBody(fmt)), chunk("data", data, truncated ? 0xfffffff0 : data.length));
          // A truncated file ends where its data ends, so the padding byte counts as data.
          const sound = truncated ? new Uint8Array([...data, ...(data.length & 1 ? [0] : [])]) : data;
          fc.pre(file.length >= 44);
          const audio = parseWav(at(offset, file));
          const frames = Math.floor(sound.length / fmt.align);
          const expected = Array.from({ length: frames * channels }, (_, i) =>
            expectedSample(sound, Math.floor(i / channels) * fmt.align + (i % channels) * width, fmt),
          );
          expect(Array.from(audio.samples)).toEqual(expected);
        }),
      runs(5_000),
    );
  }, FUZZ_TIMEOUT);

  it("gives back exactly the samples it wrote", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 0xffffffff }), fc.array(fc.integer({ min: -32_768, max: 32_767 }), { maxLength: 300 }), fc.nat(3),
        (channels, sampleRate, values, offset) => {
          const samples = Int16Array.from(values.slice(0, values.length - (values.length % channels)));
          const file = at(offset, encodeWav({ sampleRate, channels, samples }));
          expect(parseWav(file)).toEqual({ sampleRate, channels, samples });
          expect(decodeEncodedWavBytes(file)).toEqual({ sampleRate, channels, samples });
        }),
      runs(2_000),
    );
  }, FUZZ_TIMEOUT);

  it("looks at a header without failing, whatever it holds", async () => {
    await fc.assert(
      fc.property(damaged, (file) => {
        const bits = wavBitsPerSample(file);
        if (!isWavBuffer(file)) expect(bits).toBeNull();
        try {
          decodeEncodedWavBytes(file);
          expect(bits).toBe(16);
        } catch (error) {
          if (!(error instanceof WavError || error instanceof StegoError)) {
            expect((error as Error).message).toMatch(/upload the (encoded|original encoded) WAV/);
          }
        }
      }),
      runs(10_000),
    );
  }, FUZZ_TIMEOUT);
});
