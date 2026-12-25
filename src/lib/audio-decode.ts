import { measureSong, type SongLength } from "./audio-length";
import { assertAudioFileSize, declaredChannels, isWebm } from "./audio-limits";
import { assertSampleCountWithinLimits, effectiveSampleLimit, StegoError } from "./stego";
import {
  floatToInt16,
  isWavBuffer,
  parseWav,
  wavBitsPerSample,
  yieldToUi,
  type PcmAudio,
} from "./wav";

let decoding: Promise<void> = Promise.resolve();

/** Stops as soon as `signal` says so, except inside the browser's own decoder, which cannot be stopped. */
export async function decodeAudioFile(file: File, signal?: AbortSignal): Promise<PcmAudio> {
  assertAudioFileSize(file.size);
  signal?.throwIfAborted();
  const buffer = await file.arrayBuffer();
  signal?.throwIfAborted();
  if (isWavBuffer(buffer)) {
    try {
      return parseWav(buffer, assertSampleCountWithinLimits);
    } catch (error) {
      if (error instanceof StegoError) throw error;
      // Fall through to the Web Audio decoder for unusual WAV variants.
    }
  }
  // The browser cannot stop a decode, and two at once would need the memory of both.
  const before = decoding;
  let done = () => {};
  decoding = new Promise((resolve) => (done = resolve));
  try {
    await before;
    signal?.throwIfAborted();
    return await decodeWithWebAudio(file, buffer, signal);
  } finally {
    done();
  }
}

function assertEncodedWavBuffer(buffer: ArrayBuffer | Uint8Array): void {
  if (!isWavBuffer(buffer)) {
    throw new Error("Please upload the encoded WAV file. Lossy formats strip the hidden message.");
  }
  const bits = wavBitsPerSample(buffer);
  if (bits !== 16) {
    throw new Error("Songseal messages live in 16-bit WAV files. Please upload the original encoded WAV.");
  }
}

/** Parse Songseal export bytes (16-bit WAV) without a File wrapper. */
export function decodeEncodedWavBytes(buffer: Uint8Array): PcmAudio {
  assertEncodedWavBuffer(buffer);
  return parseWav(buffer, assertSampleCountWithinLimits);
}

export async function decodeEncodedWav(file: File, signal?: AbortSignal): Promise<PcmAudio> {
  assertAudioFileSize(file.size);
  signal?.throwIfAborted();
  const buffer = await file.arrayBuffer();
  signal?.throwIfAborted();
  assertEncodedWavBuffer(buffer);
  return parseWav(buffer, assertSampleCountWithinLimits);
}

/** Reads the length without decoding the song. Not finite if the browser cannot tell. */
async function readDuration(file: File): Promise<number> {
  const url = URL.createObjectURL(file);
  const player = document.createElement("audio");
  try {
    return await new Promise<number>((resolve) => {
      player.preload = "metadata";
      player.onloadedmetadata = () => resolve(player.duration);
      player.onerror = () => resolve(NaN);
      setTimeout(() => resolve(NaN), 5_000);
      player.src = url;
    });
  } finally {
    player.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

/** The browser decodes at the file's own rate first. 192 kHz is four times the usual 48 kHz. */
const MAX_RATE_RATIO = 4;

async function decodeWithWebAudio(file: File, buffer: ArrayBuffer, signal?: AbortSignal): Promise<PcmAudio> {
  const context = new AudioContext();
  try {
    // A small compressed file can hold hours of audio, and decoding sets aside memory for all of it.
    const bytes = new Uint8Array(buffer);
    const declared = declaredChannels(bytes);
    let duration = await readDuration(file);
    signal?.throwIfAborted();
    if (!Number.isFinite(duration)) {
      // Browser recordings in WebM can pack hours into very little, so a guess is no use there.
      if (declared === null || isWebm(bytes)) {
        throw new StegoError("INVALID", "This file does not say how long it is. Convert it to WAV and try again.");
      }
      // Some phones do not say. Assume an ordinary 128 kbit/s song.
      duration = file.size / 16_000;
    }
    // The header can be wrong, so go by the sound that is there. Encoders pad the end a little, so a
    // small difference does not count, and the last check on the decoded song still does.
    const most = effectiveSampleLimit() / (declared ?? 1);
    const tooManyFrames = (length: SongLength) => length.frames > most * MAX_RATE_RATIO;
    const padded = (seconds: number) => seconds * 1.02 + 1;
    const held = measureSong(bytes, (length) => tooManyFrames(length) || length.seconds > padded(most / context.sampleRate));
    if (held && tooManyFrames(held)) assertSampleCountWithinLimits(effectiveSampleLimit() + 1);
    if (held && held.seconds > padded(duration)) duration = held.seconds;
    const frames = Math.floor(duration * context.sampleRate);
    assertSampleCountWithinLimits(frames * (declared ?? 1));
    if (declared === null && frames * 8 > effectiveSampleLimit()) {
      throw new StegoError("INVALID", "Songseal can't tell how many channels this file has. Convert it to WAV and try again.");
    }
    const decoded = await context.decodeAudioData(buffer);
    signal?.throwIfAborted();
    assertSampleCountWithinLimits(decoded.length * decoded.numberOfChannels);
    const channels = decoded.numberOfChannels;
    const frameCount = decoded.length;
    const samples = new Int16Array(frameCount * channels);
    const channelData = Array.from({ length: channels }, (_, index) =>
      decoded.getChannelData(index),
    );
    const chunk = 65536;
    for (let frame = 0; frame < frameCount; frame++) {
      for (let channel = 0; channel < channels; channel++) {
        samples[frame * channels + channel] = floatToInt16(channelData[channel]![frame]!);
      }
      if (frame > 0 && frame % chunk === 0) {
        await yieldToUi();
        signal?.throwIfAborted();
      }
    }
    return {
      sampleRate: decoded.sampleRate,
      channels,
      samples,
    };
  } catch (error) {
    if (error instanceof StegoError || signal?.aborted) throw error;
    throw new Error("Could not decode this audio file. Try WAV, MP3, FLAC, OGG, or M4A.");
  } finally {
    await context.close();
  }
}
