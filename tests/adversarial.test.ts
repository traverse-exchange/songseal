import { describe, expect, it } from "vitest";
import { synthesizeDemoTrack } from "../src/lib/demo";
import {
  bufferContainsAscii,
  embedMessage,
  embedMessageV1Legacy,
  extractLsbStream,
  extractMessage,
  maxMessageBytes,
  StegoError,
} from "../src/lib/stego";
import { encodeWav, parseWav, WavError, type PcmAudio } from "../src/lib/wav";

function makeTone(seconds = 2): PcmAudio {
  const sampleRate = 22050;
  const channels = 1;
  const frames = Math.floor(sampleRate * seconds);
  const samples = new Int16Array(frames * channels);
  for (let i = 0; i < frames; i++) {
    samples[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000);
  }
  return { sampleRate, channels, samples };
}

describe("malformed and adversarial WAV handling", () => {
  it("rejects truncated buffers", () => {
    expect(() => parseWav(new Uint8Array(12))).toThrow(WavError);
  });

  it("rejects invalid RIFF/WAVE headers", () => {
    const buf = new Uint8Array(64);
    const view = new DataView(buf.buffer);
    const write = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i++) buf[offset + i] = text.charCodeAt(i);
    };
    write(0, "RIFX");
    write(8, "WAVE");
    expect(() => parseWav(buf)).toThrow(/not a WAV/);
    write(0, "RIFF");
    write(8, "XXXX");
    expect(() => parseWav(buf)).toThrow(/not a WAV/);
    view.setUint32(4, 32, true);
  });

  it("rejects missing fmt or data chunks", () => {
    const buf = new Uint8Array(48);
    const write = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i++) buf[offset + i] = text.charCodeAt(i);
    };
    write(0, "RIFF");
    write(8, "WAVE");
    new DataView(buf.buffer).setUint32(4, 40, true);
    expect(() => parseWav(buf)).toThrow(/format chunk/);
  });

  it("rejects zero-length audio data for embedding", async () => {
    const tone = makeTone(0.01);
    const wav = encodeWav(tone);
    const parsed = parseWav(wav);
    expect(parsed.samples.length).toBeGreaterThan(0);
    const empty = encodeWav({ sampleRate: 44100, channels: 1, samples: new Int16Array(0) });
    const parsedEmpty = parseWav(empty);
    expect(parsedEmpty.samples.length).toBe(0);
    await expect(embedMessage(parsedEmpty.samples, "x", "pw")).rejects.toMatchObject({
      code: "CAPACITY",
    });
  });
});

describe("steganography adversarial cases", () => {
  it("rejects oversized messages", async () => {
    const audio = makeTone(2);
    const cap = maxMessageBytes(audio.samples.length);
    const huge = "x".repeat(cap + 1);
    await expect(embedMessage(audio.samples, huge, "password")).rejects.toMatchObject({
      code: "CAPACITY",
    });
  }, 30_000);

  it("fails decrypt on bit-flips in embedded regions", async () => {
    const audio = makeTone();
    const encoded = await embedMessage(audio.samples, "tamper test", "pw");
    for (let i = 0; i < 400; i++) {
      encoded[i] = encoded[i]! ^ 1;
    }
    await expect(extractMessage(encoded, "pw")).rejects.toMatchObject({
      code: "AUTH_FAILED",
    });
  }, 30_000);

  it("treats random noise like a wrong password (v2)", async () => {
    const audio = makeTone();
    await expect(extractMessage(audio.samples, "guess")).rejects.toMatchObject({
      code: "AUTH_FAILED",
    });
  }, 30_000);

  it("v3 LSB stream contains no Songseal magic strings", async () => {
    const audio = synthesizeDemoTrack();
    const encoded = await embedMessage(audio.samples, "hidden", "secret-password");
    const lsbBytes = extractLsbStream(encoded);
    for (const needle of ["SS01", "SONG", "SEAL", "songseal"]) {
      expect(bufferContainsAscii(lsbBytes, needle)).toBe(false);
    }
  }, 120_000);

  it("still round-trips legacy v1 encodings", async () => {
    const audio = makeTone();
    const encoded = await embedMessageV1Legacy(audio.samples, "legacy", "v1-password");
    const wav = encodeWav({ ...audio, samples: encoded });
    const decoded = parseWav(wav);
    await expect(extractMessage(decoded.samples, "v1-password")).resolves.toBe("legacy");
  }, 30_000);

  it("rejects empty password and message", async () => {
    const audio = makeTone();
    await expect(embedMessage(audio.samples, "", "pw")).rejects.toBeInstanceOf(StegoError);
    await expect(embedMessage(audio.samples, "msg", "")).rejects.toBeInstanceOf(StegoError);
  });
});