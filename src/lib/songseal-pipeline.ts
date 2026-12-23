import { decodeAudioFile, decodeEncodedWav, decodeEncodedWavBytes } from "./audio-decode";
import { buildAudioIntegrityReport, type AudioIntegrityReport } from "./audio-integrity";
import { embedMessage, extractMessage } from "./stego";
import { clonePcm, encodeWav, type PcmAudio } from "./wav";

export type PipelineStage =
  | "idle"
  | "decode"
  | "derive"
  | "embed"
  | "wav"
  | "verify"
  | "done"
  | "error";

export interface PipelineProgress {
  stage: PipelineStage;
  percent: number;
  detail?: string;
}

export interface EncryptPipelineResult {
  original: PcmAudio;
  encoded: PcmAudio;
  /** The exact bytes that passed verification. Save and store these, not a WAV rebuilt from `encoded`. */
  encodedWav: Uint8Array<ArrayBuffer>;
  integrity: AudioIntegrityReport;
}

export class EncryptVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EncryptVerificationError";
  }
}

const STAGE_WEIGHT: Record<Exclude<PipelineStage, "idle" | "error">, [number, number]> = {
  decode: [0, 25],
  derive: [25, 45],
  embed: [45, 75],
  wav: [75, 88],
  verify: [88, 100],
  done: [100, 100],
};

function report(
  onProgress: ((p: PipelineProgress) => void) | undefined,
  stage: PipelineStage,
  subPercent = 0,
  detail?: string,
): void {
  if (!onProgress || stage === "idle" || stage === "error") {
    onProgress?.({ stage, percent: stage === "error" ? 0 : 0, detail });
    return;
  }
  const [lo, hi] = STAGE_WEIGHT[stage] ?? [0, 100];
  const percent = Math.min(100, lo + ((hi - lo) * subPercent) / 100);
  onProgress({ stage, percent, detail });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Songseal operation cancelled.", "AbortError");
  }
}

export async function runEncryptPipeline(
  input: { file?: File; pcm?: PcmAudio },
  message: string,
  password: string,
  options?: {
    onProgress?: (progress: PipelineProgress) => void;
    signal?: AbortSignal;
  },
): Promise<EncryptPipelineResult> {
  const { onProgress, signal } = options ?? {};
  report(onProgress, "decode", 0, "Loading audio…");
  throwIfAborted(signal);

  let original: PcmAudio;
  let originalWav: Uint8Array;
  if (input.pcm) {
    original = clonePcm(input.pcm);
    originalWav = encodeWav(original);
  } else if (input.file) {
    original = await decodeAudioFile(input.file);
    throwIfAborted(signal);
    originalWav = encodeWav(original);
  } else {
    throw new Error("A song file or PCM buffer is required.");
  }
  report(onProgress, "decode", 100);

  report(onProgress, "derive", 0, "Deriving keys (PBKDF2)…");
  throwIfAborted(signal);
  report(onProgress, "derive", 50);

  report(onProgress, "embed", 0, "Embedding hidden message…");
  const encodedSamples = await embedMessage(original.samples, message, password);
  throwIfAborted(signal);
  report(onProgress, "embed", 100);

  const encoded: PcmAudio = {
    sampleRate: original.sampleRate,
    channels: original.channels,
    samples: encodedSamples,
  };

  report(onProgress, "wav", 0, "Building encoded WAV…");
  const encodedWav = encodeWav(encoded);
  throwIfAborted(signal);
  report(onProgress, "wav", 100);

  report(onProgress, "verify", 0, "Verifying payload from exported WAV bytes…");
  let authenticated = false;
  try {
    const fromSerialized = decodeEncodedWavBytes(encodedWav);
    const roundTrip = await extractMessage(fromSerialized.samples, password);
    authenticated = roundTrip === message;
  } catch {
    authenticated = false;
  }
  throwIfAborted(signal);

  if (!authenticated) {
    wipe(encoded.samples);
    throw new EncryptVerificationError(
      "Post-encode verification failed. The exported WAV could not be recovered and cannot be saved.",
    );
  }

  const integrity = buildAudioIntegrityReport(original, encoded, {
    originalBytes: originalWav.byteLength,
    encodedBytes: encodedWav.byteLength,
    payloadAuthenticated: true,
  });
  report(onProgress, "verify", 100);
  report(onProgress, "done", 100);

  return { original, encoded, encodedWav, integrity };
}

function wipe(samples: Int16Array): void {
  samples.fill(0);
}

export async function runDecryptPipeline(
  file: File,
  password: string,
  options?: {
    onProgress?: (progress: PipelineProgress) => void;
    signal?: AbortSignal;
  },
): Promise<{ audio: PcmAudio; message: string }> {
  const { onProgress, signal } = options ?? {};
  report(onProgress, "decode", 0, "Reading WAV…");
  throwIfAborted(signal);
  const audio = await decodeEncodedWav(file);
  report(onProgress, "decode", 100);
  report(onProgress, "derive", 0, "Decrypting message…");
  const message = await extractMessage(audio.samples, password);
  throwIfAborted(signal);
  report(onProgress, "done", 100);
  return { audio, message };
}