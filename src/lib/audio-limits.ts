import { skipTags, walkBoxes, walkWebm, WEBM } from "./audio-length";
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
export function declaredChannels(file: Uint8Array): number | null {
  const bytes = skipTags(file);
  const text = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  // Its tracks are at the start, and reading on through a huge file would freeze the window.
  if (isWebm(bytes)) return webmChannels(bytes.subarray(0, 8 * 1024 * 1024));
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
  return null;
}

export function isWebm(bytes: Uint8Array): boolean {
  return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
}

/** The most channels of any track. A track that gives no number has one. */
function webmChannels(bytes: Uint8Array): number | null {
  const folders = [WEBM.segment, WEBM.tracks, WEBM.track, WEBM.audio];
  let most = 0;
  walkWebm(bytes, (id, start, end) => {
    if (id === WEBM.audio) most = Math.max(most, 1);
    if (id === WEBM.channels) {
      most = Math.max(most, bytes.subarray(start, end).reduce((total, byte) => total * 256 + byte, 0));
    }
    return folders.includes(id) ? "enter" : "skip";
  });
  return most || null;
}

/** Looks only inside the sound track's own description, so a title such as "Opus 27" is not read as one. */
function mp4Channels(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let most = 0;
  // Real songs have a few hundred boxes. A count from a file with too many to look through is not trusted.
  const complete = walkBoxes(bytes, (type, start, end) => {
    if (["mp4a", "alac", "fLaC", "Opus"].includes(type) && start + 18 <= end) most = Math.max(most, view.getUint16(start + 16));
    if (type === "stsd") return start + 8;
    return ["moov", "trak", "mdia", "minf", "stbl"].includes(type) ? "enter" : "skip";
  });
  return complete ? most || null : null;
}
