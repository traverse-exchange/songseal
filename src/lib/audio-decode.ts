import {
  floatToInt16,
  isWavBuffer,
  parseWav,
  wavBitsPerSample,
  yieldToUi,
  type PcmAudio,
} from "./wav";

export async function decodeAudioFile(file: File): Promise<PcmAudio> {
  const buffer = await file.arrayBuffer();
  if (isWavBuffer(buffer)) {
    try {
      return parseWav(buffer);
    } catch {
      // Fall through to the Web Audio decoder for unusual WAV variants.
    }
  }
  return decodeWithWebAudio(buffer);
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
  return parseWav(buffer);
}

export async function decodeEncodedWav(file: File): Promise<PcmAudio> {
  const buffer = await file.arrayBuffer();
  assertEncodedWavBuffer(buffer);
  return parseWav(buffer);
}

async function decodeWithWebAudio(buffer: ArrayBuffer): Promise<PcmAudio> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(buffer.slice(0));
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
  } catch {
    throw new Error("Could not decode this audio file. Try WAV, MP3, FLAC, OGG, or M4A.");
  } finally {
    await context.close();
  }
}
