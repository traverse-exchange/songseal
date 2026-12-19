import { describe, expect, it } from "vitest";
import {
  MAX_PERMITTED_SAMPLE_DEVIATION,
  buildAudioIntegrityReport,
  computeMaxSampleDeviation,
  computeSignalNoiseSnrDb,
  countChangedSamples,
} from "../src/lib/audio-integrity";
import { embedMessage } from "../src/lib/stego";
import { encodeWav, type PcmAudio } from "../src/lib/wav";

function tone(seconds = 1): PcmAudio {
  const sampleRate = 8000;
  const channels = 1;
  const frames = sampleRate * seconds;
  const samples = new Int16Array(frames);
  for (let i = 0; i < frames; i++) {
    samples[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 10_000);
  }
  return { sampleRate, channels, samples };
}

describe("audio integrity metrics", () => {
  it("computes SNR for known LSB perturbation", () => {
    const original = new Int16Array([1000, -2000, 3000, 0]);
    const encoded = new Int16Array([1001, -2001, 3000, 0]);
    const snr = computeSignalNoiseSnrDb(original, encoded);
    expect(snr).not.toBeNull();
    expect(snr!).toBeGreaterThan(60);
    expect(computeMaxSampleDeviation(original, encoded)).toBe(1);
    expect(countChangedSamples(original, encoded)).toBe(2);
  });

  it("handles silent original signal", () => {
    const original = new Int16Array(8);
    const encoded = new Int16Array(8);
    encoded[3] = 1;
    expect(computeSignalNoiseSnrDb(original, encoded)).toBe(Number.NEGATIVE_INFINITY);
  });

  it("reports perfect match SNR as infinity", () => {
    const s = new Int16Array([1, 2, 3]);
    expect(computeSignalNoiseSnrDb(s, s.slice())).toBe(Number.POSITIVE_INFINITY);
  });

  it("builds a passing report after v2 embed", async () => {
    const audio = tone(2);
    const encodedSamples = await embedMessage(audio.samples, "integrity", "pw");
    const encoded: PcmAudio = { ...audio, samples: encodedSamples };
    const originalWav = encodeWav(audio);
    const encodedWav = encodeWav(encoded);

    const report = buildAudioIntegrityReport(audio, encoded, {
      originalBytes: originalWav.byteLength,
      encodedBytes: encodedWav.byteLength,
      payloadAuthenticated: true,
    });

    expect(report.sampleRatePreserved).toBe("pass");
    expect(report.channelsPreserved).toBe("pass");
    expect(report.durationPreserved).toBe("pass");
    expect(report.lsbOnlyChanges).toBe("pass");
    expect(report.maxSampleDeviation).toBeLessThanOrEqual(MAX_PERMITTED_SAMPLE_DEVIATION);
    expect(report.deviationWithinBounds).toBe("pass");
    expect(report.changedSamplePercent).toBeGreaterThan(0);
    expect(report.originalBytes).toBe(encodedBytesSameSize(originalWav, encodedWav));
  }, 30_000);
});

function encodedBytesSameSize(a: Uint8Array, b: Uint8Array): number {
  expect(a.byteLength).toBe(b.byteLength);
  return a.byteLength;
}