import { samplesDifferOnlyInLsb } from "./stego";
import type { PcmAudio } from "./wav";

export type IntegrityCheck = "pass" | "fail";

export interface AudioIntegrityReport {
  sampleRatePreserved: IntegrityCheck;
  channelsPreserved: IntegrityCheck;
  durationPreserved: IntegrityCheck;
  payloadAuthenticated: IntegrityCheck | "skipped";
  maxSampleDeviation: number;
  lsbOnlyChanges: IntegrityCheck;
  deviationWithinBounds: IntegrityCheck;
  snrDb: number | null;
  changedSampleCount: number;
  totalSampleCount: number;
  changedSamplePercent: number;
  originalBytes: number;
  encodedBytes: number;
}

export const MAX_PERMITTED_SAMPLE_DEVIATION = 1;

export function computeSignalNoiseSnrDb(original: Int16Array, encoded: Int16Array): number | null {
  if (original.length !== encoded.length) {
    return null;
  }
  let signalPower = 0;
  let noisePower = 0;
  for (let i = 0; i < original.length; i++) {
    const s = original[i]!;
    const e = encoded[i]!;
    signalPower += s * s;
    const delta = s - e;
    noisePower += delta * delta;
  }
  if (signalPower === 0) {
    return noisePower === 0 ? null : Number.NEGATIVE_INFINITY;
  }
  if (noisePower === 0) {
    return Number.POSITIVE_INFINITY;
  }
  return 10 * Math.log10(signalPower / noisePower);
}

export function computeMaxSampleDeviation(original: Int16Array, encoded: Int16Array): number {
  if (original.length !== encoded.length) {
    return Number.POSITIVE_INFINITY;
  }
  let max = 0;
  for (let i = 0; i < original.length; i++) {
    const delta = Math.abs(original[i]! - encoded[i]!);
    if (delta > max) max = delta;
  }
  return max;
}

export function countChangedSamples(original: Int16Array, encoded: Int16Array): number {
  if (original.length !== encoded.length) {
    return original.length;
  }
  let changed = 0;
  for (let i = 0; i < original.length; i++) {
    if (original[i] !== encoded[i]) changed += 1;
  }
  return changed;
}

export function buildAudioIntegrityReport(
  original: PcmAudio,
  encoded: PcmAudio,
  options?: {
    originalBytes?: number;
    encodedBytes?: number;
    payloadAuthenticated?: boolean;
  },
): AudioIntegrityReport {
  const totalSampleCount = original.samples.length;
  const changedSampleCount = countChangedSamples(original.samples, encoded.samples);
  const maxSampleDeviation = computeMaxSampleDeviation(original.samples, encoded.samples);
  const snrDb = computeSignalNoiseSnrDb(original.samples, encoded.samples);
  const lsbOk = samplesDifferOnlyInLsb(original.samples, encoded.samples);

  let payloadAuthenticated: IntegrityCheck | "skipped" = "skipped";
  if (options?.payloadAuthenticated === true) {
    payloadAuthenticated = "pass";
  } else if (options?.payloadAuthenticated === false) {
    payloadAuthenticated = "fail";
  }

  return {
    sampleRatePreserved: original.sampleRate === encoded.sampleRate ? "pass" : "fail",
    channelsPreserved: original.channels === encoded.channels ? "pass" : "fail",
    durationPreserved:
      original.samples.length === encoded.samples.length &&
      original.sampleRate === encoded.sampleRate &&
      original.channels === encoded.channels
        ? "pass"
        : "fail",
    payloadAuthenticated,
    maxSampleDeviation,
    lsbOnlyChanges: lsbOk ? "pass" : "fail",
    deviationWithinBounds:
      maxSampleDeviation <= MAX_PERMITTED_SAMPLE_DEVIATION ? "pass" : "fail",
    snrDb,
    changedSampleCount,
    totalSampleCount,
    changedSamplePercent:
      totalSampleCount > 0 ? (changedSampleCount / totalSampleCount) * 100 : 0,
    originalBytes: options?.originalBytes ?? 0,
    encodedBytes: options?.encodedBytes ?? 0,
  };
}

export function formatSnrDb(snrDb: number | null): string {
  if (snrDb === null) return "n/a (silent signal)";
  if (snrDb === Number.POSITIVE_INFINITY) return "∞ dB";
  if (snrDb === Number.NEGATIVE_INFINITY) return "−∞ dB";
  return `${snrDb.toFixed(2)} dB`;
}