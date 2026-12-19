import { describe, expect, it, vi } from "vitest";
import { decodeEncodedWavBytes } from "../src/lib/audio-decode";
import {
  EncryptVerificationError,
  runEncryptPipeline,
} from "../src/lib/songseal-pipeline";
import * as stego from "../src/lib/stego";
import * as wav from "../src/lib/wav";
import type { PcmAudio } from "../src/lib/wav";

function shortTone(): PcmAudio {
  const sampleRate = 8000;
  const samples = new Int16Array(sampleRate);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.sin((i / sampleRate) * 440 * Math.PI * 2) * 5000;
  }
  return { sampleRate, channels: 1, samples };
}

describe("SS-001 serialized WAV export verification", () => {
  it("verifies message recovery from actual serialized WAV bytes on success", async () => {
    const message = "hello-from-serialized-bytes";
    const password = "test-password-123";
    const result = await runEncryptPipeline({ pcm: shortTone() }, message, password);
    expect(result.encodedWav.byteLength).toBeGreaterThan(0);
    const fromBytes = decodeEncodedWavBytes(result.encodedWav);
    await expect(stego.extractMessage(fromBytes.samples, password)).resolves.toBe(message);
  }, 60_000);

  it("rejects export when serialized WAV bytes do not round-trip the message", async () => {
    const realEncodeWav = wav.encodeWav;
    const pristineTone = shortTone();
    let encodeCalls = 0;
    vi.spyOn(wav, "encodeWav").mockImplementation((pcm) => {
      encodeCalls += 1;
      if (encodeCalls === 2) {
        return realEncodeWav(pristineTone);
      }
      return realEncodeWav(pcm);
    });

    await expect(
      runEncryptPipeline({ pcm: pristineTone }, "corrupt-me", "test-password-123"),
    ).rejects.toBeInstanceOf(EncryptVerificationError);

    vi.restoreAllMocks();
  }, 60_000);

});