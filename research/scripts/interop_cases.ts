/** Sealing inputs built only from integers, so every engine must produce the same bytes. */
import { embedMessage } from "../../src/lib/stego";
import { encodeWav } from "../../src/lib/wav";

export const CASES = [
  { name: "mono-8k", sampleRate: 8000, channels: 1, frames: 16000, message: "plain text", password: "interop" },
  { name: "stereo-44k", sampleRate: 44100, channels: 2, frames: 88200, message: "Ünïcode 音楽 🎵 مرحبا", password: "pässwörd 🔑" },
  { name: "six-channel-48k", sampleRate: 48000, channels: 6, frames: 24000, message: "x".repeat(5000), password: "interop" },
];

export async function sealCase(c: (typeof CASES)[number]): Promise<Uint8Array> {
  const samples = new Int16Array(c.frames * c.channels);
  let s = 20261222;
  for (let i = 0; i < samples.length; i++) {
    s = (Math.imul(s, 1103515245) + 12345) | 0;
    samples[i] = s >> 17;
  }
  const entropy = { salt: Uint8Array.from({ length: 16 }, (_, i) => i * 7), iv: Uint8Array.from({ length: 12 }, (_, i) => 255 - i) };
  return encodeWav({ ...c, samples: await embedMessage(samples, c.message, c.password, { entropy }) });
}
