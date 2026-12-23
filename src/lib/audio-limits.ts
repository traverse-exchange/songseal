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
