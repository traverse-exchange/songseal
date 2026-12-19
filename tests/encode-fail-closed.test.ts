import { describe, expect, it, vi } from "vitest";
import { runEncryptPipeline, EncryptVerificationError } from "../src/lib/songseal-pipeline";
import * as stego from "../src/lib/stego";
import type { PcmAudio } from "../src/lib/wav";

function shortTone(): PcmAudio {
  const sampleRate = 8000;
  const samples = new Int16Array(sampleRate);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.sin((i / sampleRate) * 440 * Math.PI * 2) * 5000;
  }
  return { sampleRate, channels: 1, samples };
}

describe("fail-closed post-encode verification", () => {
  it("throws and leaves no authentic encoded output when round-trip fails", async () => {
    vi.spyOn(stego, "embedMessage").mockImplementation(async (samples) => new Int16Array(samples));
    vi.spyOn(stego, "extractMessage").mockRejectedValue(new Error("simulated auth failure"));

    await expect(
      runEncryptPipeline({ pcm: shortTone() }, "hello", "test-password-123"),
    ).rejects.toBeInstanceOf(EncryptVerificationError);

    vi.restoreAllMocks();
  });
});