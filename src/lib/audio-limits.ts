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
  if (text(0, 4) === "fLaC") return ((bytes[20]! >> 1) & 7) + 1;
  if (text(0, 4) === "OggS") {
    const header = text(0, 512);
    const vorbis = header.indexOf("\x01vorbis");
    const opus = header.indexOf("OpusHead");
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
  return null;
}

/** Looks only inside the sound track's own description, so a title such as "Opus 27" is not read as one. */
function mp4Channels(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let most = 0;
  const walk = (start: number, end: number) => {
    for (let at = start; at + 8 <= end; ) {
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
  return most || null;
}
