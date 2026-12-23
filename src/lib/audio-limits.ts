import { effectiveSampleLimit } from "./stego";

/** The most file Songseal reads: its longest song as 32-bit samples, plus room for cover art. */
export function maxAudioFileBytes(): number {
  return effectiveSampleLimit() * 4 + 16 * 1024 * 1024;
}

export function assertAudioFileSize(size: number): void {
  const limit = maxAudioFileBytes();
  if (size > limit) {
    throw new Error(`This file is too large. The most Songseal can open here is ${Math.floor(limit / 1024 / 1024)} MB.`);
  }
}

/** The channel count from a compressed file's own header, or null for a kind not listed here. */
export function declaredChannels(bytes: Uint8Array): number | null {
  const text = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (text(0, 3) === "ID3") {
    // Tags can come before any of these. Four bytes of seven bits each give their size.
    const size = 10 + [6, 7, 8, 9].reduce((total, at) => total * 128 + (bytes[at]! & 127), 0);
    return bytes.length > size + 4 ? declaredChannels(bytes.subarray(size)) : null;
  }
  // Both of these are at the start, and reading on through a huge file would freeze the window.
  const start = bytes.subarray(0, 8 * 1024 * 1024);
  if (isWebm(bytes)) return webmChannels(start);
  if (text(0, 4) === "fLaC") return ((bytes[20]! >> 1) & 7) + 1;
  if (text(0, 4) === "OggS") {
    const header = text(0, 512);
    const vorbis = header.indexOf("\x01vorbis");
    const opus = header.indexOf("OpusHead");
    const flac = header.indexOf("\x7fFLAC");
    if (flac > 0) return ((bytes[flac + 29]! >> 1) & 7) + 1;
    return (vorbis > 0 && bytes[vorbis + 11]) || (opus > 0 && bytes[opus + 9]) || null;
  }
  if (text(4, 8) === "ftyp") return mp4Channels(bytes);
  if (bytes[0] === 0xff && (bytes[1]! & 0xf6) === 0xf0) {
    // Raw AAC. 7 means eight channels, and 0 means it is written somewhere else.
    const channels = ((bytes[2]! & 1) << 2) | (bytes[3]! >> 6);
    return channels === 7 ? 8 : channels || null;
  }
  // MP3 never has more than two.
  if (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) return 2;
  if (bytes[0] === 0) {
    // Some MP3 files start with empty space.
    const first = start.findIndex((byte) => byte !== 0);
    if (bytes[first] === 0xff || bytes[first] === 0x49) return declaredChannels(bytes.subarray(first));
  }
  return null;
}

export function isWebm(bytes: Uint8Array): boolean {
  return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
}

/** The most channels of any track. A track that gives no number has one. */
function webmChannels(bytes: Uint8Array): number | null {
  const SEGMENT = 0x18538067;
  const TRACKS = 0x1654ae6b;
  const TRACK = 0xae;
  const AUDIO = 0xe1;
  const CHANNELS = 0x9f;
  let most = 0;
  // Numbers start with as many zero bits as they have further bytes.
  const read = (at: number, keepMarker: boolean) => {
    const length = Math.clz32(bytes[at] ?? 0) - 23;
    let value = keepMarker ? bytes[at]! : bytes[at]! & (0xff >> length);
    let unknown = value === 0xff >> length;
    for (let i = 1; i < length; i++) {
      value = value * 256 + (bytes[at + i] ?? 0);
      unknown &&= bytes[at + i] === 0xff;
    }
    return { value: unknown && !keepMarker ? Infinity : value, next: at + length };
  };
  const walk = (start: number, end: number) => {
    for (let at = start; at < end; ) {
      const id = read(at, true);
      const size = read(id.next, false);
      const boxEnd = Math.min(size.next + size.value, end);
      if (id.value === AUDIO) most = Math.max(most, 1);
      if (id.value === CHANNELS) {
        const channels = bytes.subarray(size.next, boxEnd).reduce((total, byte) => total * 256 + byte, 0);
        most = Math.max(most, channels);
      }
      if ([SEGMENT, TRACKS, TRACK, AUDIO].includes(id.value)) walk(size.next, boxEnd);
      // The sound itself follows the tracks, so there is no need to go through it.
      if (id.value === TRACKS) return;
      at = boxEnd;
    }
  };
  walk(0, bytes.length);
  return most || null;
}

/** Looks only inside the sound track's own description, so a title such as "Opus 27" is not read as one. */
function mp4Channels(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let most = 0;
  let boxes = 0;
  const walk = (start: number, end: number) => {
    for (let at = start; at + 8 <= end; ) {
      // Real songs have a few hundred. Millions of tiny ones would freeze the window.
      if (++boxes > 100_000) return;
      let size = view.getUint32(at);
      if (size === 1 && at + 16 <= end) size = Number(view.getBigUint64(at + 8));
      if (size === 0) size = end - at;
      if (size < 8) return;
      const boxEnd = Math.min(at + size, end);
      const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
      if (["moov", "trak", "mdia", "minf", "stbl"].includes(type)) walk(at + 8, boxEnd);
      if (type === "stsd") walk(at + 16, boxEnd);
      if (["mp4a", "alac", "fLaC", "Opus"].includes(type) && at + 26 <= end) {
        most = Math.max(most, view.getUint16(at + 24));
      }
      at += size;
    }
  };
  walk(0, bytes.length);
  return boxes > 100_000 ? null : most || null;
}
