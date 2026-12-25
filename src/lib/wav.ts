const MAX_CHANNELS = 8;

export interface PcmAudio {
  sampleRate: number;
  channels: number;
  samples: Int16Array;
}

export class WavError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WavError";
  }
}

function readFourCC(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

function clampInt16(value: number): number {
  if (value > 32767) return 32767;
  if (value < -32768) return -32768;
  return value | 0;
}

export function floatToInt16(sample: number): number {
  const clipped = Math.max(-1, Math.min(1, sample));
  return clampInt16(Math.round(clipped * 32767));
}

export function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function isLittleEndian(): boolean {
  const buffer = new ArrayBuffer(2);
  new DataView(buffer).setUint16(0, 0x00ff, true);
  return new Uint8Array(buffer)[0] === 0xff;
}

const LITTLE_ENDIAN = isLittleEndian();

export function durationSeconds(audio: PcmAudio): number {
  if (audio.sampleRate <= 0 || audio.channels <= 0) return 0;
  return audio.samples.length / audio.channels / audio.sampleRate;
}

/** The size of the file `encodeWav` makes, without making it. */
export function wavByteLength(audio: PcmAudio): number {
  return 44 + audio.samples.length * 2;
}

export function encodeWav(audio: PcmAudio): Uint8Array<ArrayBuffer> {
  const { sampleRate, channels, samples } = audio;
  if (channels < 1 || channels > MAX_CHANNELS) {
    throw new WavError("Unsupported channel count.");
  }
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(wavByteLength(audio));
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      bytes[offset + i] = text.charCodeAt(i);
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  if (LITTLE_ENDIAN) {
    bytes.set(
      new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
      44,
    );
  } else {
    let offset = 44;
    for (let i = 0; i < samples.length; i++) {
      view.setInt16(offset, samples[i]!, true);
      offset += 2;
    }
  }
  return bytes;
}

interface FmtInfo {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  blockAlign: number;
}

function parseFmt(view: DataView, offset: number, size: number): FmtInfo {
  if (size < 16) {
    throw new WavError("The WAV format chunk is incomplete.");
  }
  let audioFormat = view.getUint16(offset, true);
  const channels = view.getUint16(offset + 2, true);
  const sampleRate = view.getUint32(offset + 4, true);
  const blockAlign = view.getUint16(offset + 12, true);
  const bitsPerSample = view.getUint16(offset + 14, true);

  if (audioFormat === 0xfffe) {
    if (size < 40) {
      throw new WavError("The WAV extensible format chunk is incomplete.");
    }
    audioFormat = view.getUint16(offset + 24, true);
  }

  return { audioFormat, channels, sampleRate, bitsPerSample, blockAlign };
}

function decodePcmSamples(
  bytes: Uint8Array,
  dataOffset: number,
  dataSize: number,
  fmt: FmtInfo,
  checkSize: (sampleCount: number) => void,
): Int16Array {
  const { audioFormat, bitsPerSample, blockAlign, channels } = fmt;
  if (channels < 1) {
    throw new WavError("The WAV file has no audio channels.");
  }
  // The header alone sets this, so check it before it decides how much memory to use.
  if (channels > MAX_CHANNELS) {
    throw new WavError("Unsupported channel count.");
  }

  if (!(audioFormat === 1 && [8, 16, 24, 32].includes(bitsPerSample)) && !(audioFormat === 3 && bitsPerSample === 32)) {
    throw new WavError("This WAV encoding is not supported. Use a PCM or IEEE-float WAV file.");
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameSize = blockAlign || bytesPerSample * channels;
  // A block too small for its own samples would claim more of them than the file holds.
  if (frameSize < bytesPerSample * channels) {
    throw new WavError("The WAV file has an invalid block alignment.");
  }

  const frameCount = Math.floor(dataSize / frameSize);
  checkSize(frameCount * channels);
  if (
    LITTLE_ENDIAN &&
    audioFormat === 1 &&
    bitsPerSample === 16 &&
    frameSize === channels * 2 &&
    (bytes.byteOffset + dataOffset) % 2 === 0
  ) {
    return new Int16Array(bytes.buffer, bytes.byteOffset + dataOffset, frameCount * channels);
  }
  const samples = new Int16Array(frameCount * channels);

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let frame = 0; frame < frameCount; frame++) {
    const frameOffset = dataOffset + frame * frameSize;
    for (let channel = 0; channel < channels; channel++) {
      const sampleOffset = frameOffset + channel * bytesPerSample;
      let value = 0;
      if (audioFormat === 3) {
        value = floatToInt16(view.getFloat32(sampleOffset, true));
      } else if (bitsPerSample === 8) {
        value = (bytes[sampleOffset]! - 128) << 8;
      } else if (bitsPerSample === 16) {
        value = view.getInt16(sampleOffset, true);
      } else if (bitsPerSample === 24) {
        const b0 = bytes[sampleOffset]!;
        const b1 = bytes[sampleOffset + 1]!;
        const b2 = bytes[sampleOffset + 2]!;
        let packed = b0 | (b1 << 8) | (b2 << 16);
        if (packed & 0x800000) packed |= ~0xffffff;
        value = packed >> 8;
      } else {
        value = view.getInt32(sampleOffset, true) >> 16;
      }
      samples[frame * channels + channel] = clampInt16(value);
    }
  }
  return samples;
}

/**
 * `checkSize` runs before memory is set aside for the samples, and throws to refuse them.
 * An ordinary 16-bit file already holds its samples as they are used, so the result shares the memory of `buffer`.
 */
export function parseWav(
  buffer: ArrayBuffer | Uint8Array,
  checkSize: (sampleCount: number) => void = () => {},
): PcmAudio {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 44) {
    throw new WavError("This file is too small to be a WAV recording.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readFourCC(view, 0) !== "RIFF" || readFourCC(view, 8) !== "WAVE") {
    throw new WavError("This file is not a WAV recording.");
  }

  let offset = 12;
  let fmt: FmtInfo | null = null;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= bytes.length) {
    const id = readFourCC(view, offset);
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (dataStart + size > bytes.length) {
      if (id === "data") {
        dataOffset = dataStart;
        dataSize = bytes.length - dataStart;
        break;
      }
      throw new WavError("The WAV file is truncated.");
    }
    if (id === "fmt ") {
      fmt = parseFmt(view, dataStart, size);
    } else if (id === "data") {
      dataOffset = dataStart;
      dataSize = size;
    }
    offset = dataStart + size + (size & 1);
  }

  if (!fmt) {
    throw new WavError("The WAV file is missing its format chunk.");
  }
  if (dataOffset < 0) {
    throw new WavError("The WAV file is missing its audio data.");
  }
  if (fmt.sampleRate <= 0) {
    throw new WavError("The WAV file has an invalid sample rate.");
  }

  return {
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    samples: decodePcmSamples(bytes, dataOffset, dataSize, fmt, checkSize),
  };
}

export function isWavBuffer(buffer: ArrayBuffer | Uint8Array): boolean {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 12) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return readFourCC(view, 0) === "RIFF" && readFourCC(view, 8) === "WAVE";
}

export function wavBitsPerSample(buffer: ArrayBuffer | Uint8Array): number | null {
  try {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (readFourCC(view, 0) !== "RIFF" || readFourCC(view, 8) !== "WAVE") {
      return null;
    }
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const id = readFourCC(view, offset);
      const size = view.getUint32(offset + 4, true);
      const dataStart = offset + 8;
      if (id === "fmt " && size >= 16) {
        return view.getUint16(dataStart + 14, true);
      }
      offset = dataStart + size + (size & 1);
    }
  } catch {
    return null;
  }
  return null;
}

export function clonePcm(audio: PcmAudio): PcmAudio {
  return {
    sampleRate: audio.sampleRate,
    channels: audio.channels,
    samples: new Int16Array(audio.samples),
  };
}
