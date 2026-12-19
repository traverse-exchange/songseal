import { describe, expect, it } from "vitest";
import { synthesizeDemoTrack } from "../src/lib/demo";
import {
  embedMessage,
  extractHeader,
  extractMessage,
  maxMessageBytes,
  samplesDifferOnlyInLsb,
  StegoError,
} from "../src/lib/stego";
import { encodeWav, parseWav, type PcmAudio } from "../src/lib/wav";

function makeTone(seconds = 2): PcmAudio {
  const sampleRate = 22050;
  const channels = 2;
  const frames = Math.floor(sampleRate * seconds);
  const samples = new Int16Array(frames * channels);
  for (let i = 0; i < frames; i++) {
    const value = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000);
    samples[i * 2] = value;
    samples[i * 2 + 1] = Math.round(value * 0.8);
  }
  return { sampleRate, channels, samples };
}

async function roundTrip(audio: PcmAudio, message: string, password: string): Promise<string> {
  const encodedSamples = await embedMessage(audio.samples, message, password);
  const wav = encodeWav({ ...audio, samples: encodedSamples });
  const decoded = parseWav(wav);
  return extractMessage(decoded.samples, password);
}

describe("encrypt → WAV → decrypt", () => {
  it("round-trips Unicode, emoji, and punctuation", async () => {
    const audio = makeTone();
    const message = "Meet at the pier — 世界 🎵🔐 café";
    const password = "correct horse battery staple";
    await expect(roundTrip(audio, message, password)).resolves.toBe(message);
  }, 30_000);

  it("round-trips a long message", async () => {
    const audio = makeTone(4);
    const message = `Long note: ${"Songseal hides ciphertext in PCM samples. ".repeat(80)}`;
    const password = "long-message-password";
    expect(new TextEncoder().encode(message).length).toBeLessThan(
      maxMessageBytes(audio.samples.length),
    );
    await expect(roundTrip(audio, message, password)).resolves.toBe(message);
  }, 30_000);

  it("round-trips a generated demo track", async () => {
    const audio = synthesizeDemoTrack();
    const message = "Demo track secret";
    await expect(roundTrip(audio, message, "demo-password")).resolves.toBe(message);
  }, 120_000);

  it("changes only least-significant bits", async () => {
    const audio = makeTone();
    const encoded = await embedMessage(audio.samples, "lsb check", "password");
    expect(samplesDifferOnlyInLsb(audio.samples, encoded)).toBe(true);
    expect(encoded.some((sample, index) => sample !== audio.samples[index])).toBe(true);
  }, 30_000);
});

describe("rejection cases", () => {
  it("rejects a wrong password without returning plaintext", async () => {
    const audio = makeTone();
    const encoded = await embedMessage(audio.samples, "classified", "right-password");
    await expect(extractMessage(encoded, "wrong-password")).rejects.toMatchObject({
      code: "AUTH_FAILED",
    });
  }, 30_000);

  it("rejects tampered audio", async () => {
    const audio = makeTone();
    const encoded = await embedMessage(audio.samples, "do not alter", "tamper-password");
    for (let i = 200; i < 800; i++) {
      encoded[i] = encoded[i]! ^ 1;
    }
    await expect(extractMessage(encoded, "tamper-password")).rejects.toBeInstanceOf(StegoError);
  }, 30_000);

  it("rejects a non-encoded audio file", async () => {
    const audio = makeTone();
    await expect(extractHeader(audio.samples)).rejects.toMatchObject({
      code: "NO_PAYLOAD",
    });
    await expect(extractMessage(audio.samples, "anything")).rejects.toMatchObject({
      code: "AUTH_FAILED",
    });
  }, 15_000);
});
