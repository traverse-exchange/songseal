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

export async function decodeAudioFile(file: File): Promise<PcmAudio> {
  assertAudioFileSize(file.size);
  const buffer = await file.arrayBuffer();
  if (isWavBuffer(buffer)) {
    try {
      return parseWav(buffer, assertSampleCountWithinLimits);
    } catch (error) {
      if (error instanceof StegoError) throw error;
      // Fall through to the Web Audio decoder for unusual WAV variants.
    }
  }
  return decodeWithWebAudio(file, buffer);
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

export async function decodeEncodedWav(file: File): Promise<PcmAudio> {
  assertAudioFileSize(file.size);
  const buffer = await file.arrayBuffer();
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

async function decodeWithWebAudio(file: File, buffer: ArrayBuffer): Promise<PcmAudio> {
  const context = new AudioContext();
  try {
    // A small compressed file can hold hours of audio, and decoding sets aside memory for all of it.
    const bytes = new Uint8Array(buffer);
    const declared = declaredChannels(bytes);
    let duration = await readDuration(file);
    if (!Number.isFinite(duration)) {
      // Browser recordings in WebM can pack hours into very little, so a guess is no use there.
      if (declared === null || isWebm(bytes)) {
        throw new StegoError("INVALID", "This file does not say how long it is. Convert it to WAV and try again.");
      }
      // Some phones do not say. Assume an ordinary 128 kbit/s song.
      duration = file.size / 16_000;
    }
    const frames = Math.floor(duration * context.sampleRate);
    assertSampleCountWithinLimits(frames * (declared ?? 1));
    if (declared === null && frames * 8 > effectiveSampleLimit()) {
      throw new StegoError("INVALID", "Songseal can't tell how many channels this file has. Convert it to WAV and try again.");
    }
    const decoded = await context.decodeAudioData(buffer);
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
      }
    }
    return {
      sampleRate: decoded.sampleRate,
      channels,
      samples,
    };
  } catch (error) {
    if (error instanceof StegoError) throw error;
    throw new Error("Could not decode this audio file. Try WAV, MP3, FLAC, OGG, or M4A.");
  } finally {
    await context.close();
  }
}
