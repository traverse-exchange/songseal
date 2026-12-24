import { readFileSync, writeFileSync } from "node:fs";
import { bytesToBits, crc32 } from "../src/lib/bytes";
import { decodeEncodedWavBytes } from "../src/lib/audio-decode";
import { deriveMessageKeys } from "../src/lib/crypto";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import { MAX_VAULT_BACKUP_IMPORT_BYTES } from "../src/lib/messenger/limits";
import { domainSeed, selectUniqueIndicesKeystream, selectUniqueIndicesSync } from "../src/lib/prng";
import { runEncryptPipeline } from "../src/lib/songseal-pipeline";
import {
  embedMessage,
  extractMessage,
  HEADER_BITS,
  HEADER_BYTES,
  MAGIC,
  MAX_SAMPLE_COUNT,
  maxPayloadBytesV2,
  saltPositionsV2,
  saltPositionsV4,
  StegoError,
} from "../src/lib/stego";
import { openVault, sealVault } from "../src/lib/vault";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import { encodeWav, WavError, type PcmAudio } from "../src/lib/wav";

const FIVE_MINUTES = 44_100 * 2 * 300;
const PASSWORD = "budget-password";
const MESSAGE = "A short message.";

function song(samples: number): PcmAudio {
  const out = new Int16Array(samples);
  for (let i = 0; i < samples; i++) out[i] = ((i * 41) % 16_001) - 8_000;
  return { sampleRate: 44_100, channels: 2, samples: out };
}

async function sealedWav(samples: number): Promise<Uint8Array> {
  const audio = song(samples);
  audio.samples = await embedMessage(audio.samples, MESSAGE, PASSWORD);
  return encodeWav(audio);
}

/**
 * A song whose hidden length says that the whole song is message, so refusing it means reading all of it.
 * The sender must know the password, except with v1, which keeps the length where anyone can write it.
 */
async function hostileWav(samples: number, version: 1 | 2 | 4): Promise<Uint8Array> {
  const audio = song(samples);
  const put = (at: Uint32Array, bytes: Uint8Array) =>
    bytesToBits(bytes).forEach((bit, i) => (audio.samples[at[i]!] = (audio.samples[at[i]!]! & ~1) | bit));
  if (version === 1) {
    const head = new Uint8Array(HEADER_BYTES);
    head.set([...MAGIC, 1, 1]);
    const view = new DataView(head.buffer);
    view.setUint32(34, Math.floor((samples - HEADER_BITS) / 8), true);
    view.setUint32(38, crc32(head.subarray(0, 38)), true);
    put(selectUniqueIndicesKeystream(samples, HEADER_BITS, await domainSeed("songseal.header.v1")), head);
    return encodeWav(audio);
  }
  const salt = new Uint8Array(16).fill(7);
  const slots = await (version === 2 ? saltPositionsV2 : saltPositionsV4)(samples);
  put(slots, salt);
  const { stegoKey } = await deriveMessageKeys(PASSWORD, salt);
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, maxPayloadBytesV2(samples) - 4, true);
  const select = version === 2 ? selectUniqueIndicesSync : selectUniqueIndicesKeystream;
  put(select(samples, 32, await domainSeed(`songseal.payload.v${version}`, stegoKey), new Set(slots)), length);
  return encodeWav(audio);
}

function header(channels: number, blockAlign: number, claimed: number, held: number): Uint8Array {
  const wav = encodeWav({ sampleRate: 44_100, channels: 1, samples: new Int16Array(held / 2) });
  const view = new DataView(wav.buffer);
  view.setUint16(22, channels, true);
  view.setUint16(32, blockAlign, true);
  view.setUint32(40, claimed, true);
  return wav;
}

async function refuses(work: () => unknown, kind: new (...args: never[]) => Error): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (error instanceof kind) return;
    throw error;
  }
  throw new Error("This should have been refused.");
}

/** Each case prepares its input, then returns the work to measure. */
const cases: Record<string, () => Promise<() => Promise<void>>> = {
  "seal a 5-minute song": async () => {
    const pcm = song(FIVE_MINUTES);
    return async () => void (await runEncryptPipeline({ pcm }, MESSAGE, PASSWORD));
  },
  "seal the longest song allowed": async () => {
    const pcm = song(MAX_SAMPLE_COUNT);
    return async () => void (await runEncryptPipeline({ pcm }, MESSAGE, PASSWORD));
  },
  "open a 5-minute song": async () => {
    const wav = await sealedWav(FIVE_MINUTES);
    return async () => {
      if ((await extractMessage(decodeEncodedWavBytes(wav).samples, PASSWORD)) !== MESSAGE) throw new Error("Wrong message.");
    };
  },
  "open a 5-minute song with the wrong password": async () => {
    const wav = await sealedWav(FIVE_MINUTES);
    return () => refuses(() => extractMessage(decodeEncodedWavBytes(wav).samples, "wrong"), StegoError);
  },
  "open the longest song allowed": async () => {
    const wav = await sealedWav(MAX_SAMPLE_COUNT);
    return async () => {
      if ((await extractMessage(decodeEncodedWavBytes(wav).samples, PASSWORD)) !== MESSAGE) throw new Error("Wrong message.");
    };
  },
  "refuse a v4 song that claims to be full of message": async () => {
    const wav = await hostileWav(FIVE_MINUTES, 4);
    return () => refuses(() => extractMessage(decodeEncodedWavBytes(wav).samples, PASSWORD), StegoError);
  },
  "refuse a v2 song that claims to be full of message": async () => {
    const wav = await hostileWav(FIVE_MINUTES, 2);
    return () => refuses(() => extractMessage(decodeEncodedWavBytes(wav).samples, PASSWORD), StegoError);
  },
  "refuse a v1 song that claims to be full of message, with any password": async () => {
    const wav = await hostileWav(FIVE_MINUTES, 1);
    return () => refuses(() => extractMessage(decodeEncodedWavBytes(wav).samples, "anything"), StegoError);
  },
  "refuse a WAV that claims more sound than it holds": async () => {
    const wav = header(8, 1, 0xfffffff0, 19_800_000);
    return () => refuses(() => decodeEncodedWavBytes(wav), WavError);
  },
  "refuse a WAV longer than the limit": async () => {
    const wav = header(1, 2, 0xfffffff0, (MAX_SAMPLE_COUNT + 1) * 2);
    return () => refuses(() => decodeEncodedWavBytes(wav), StegoError);
  },
  "seal and open the largest vault allowed": async () => {
    const entry = (i: number) => ({ id: `${i}`, label: "l".repeat(100), password: "p".repeat(100), note: "n".repeat(800), createdAt: i });
    // Base64 makes the sealed file a third larger than its contents.
    const count = Math.floor((MAX_VAULT_BACKUP_IMPORT_BYTES * 0.74) / JSON.stringify(entry(9_999)).length);
    const entries = Array.from({ length: count }, (_, i) => entry(i));
    return async () => {
      const blob = await sealVault(PASSWORD, sealVaultPayloadShape(entries, defaultMessengerState()));
      const size = JSON.stringify(blob).length;
      if (size > MAX_VAULT_BACKUP_IMPORT_BYTES || size < MAX_VAULT_BACKUP_IMPORT_BYTES * 0.9) throw new Error(`Not the largest: ${size}`);
      if ((await openVault(PASSWORD, blob)).entries.length !== count) throw new Error("Lost entries.");
    };
  },
  "refuse a vault that asks for a slow password step": async () => {
    const blob = await sealVault(PASSWORD, sealVaultPayloadShape([], defaultMessengerState()));
    return () => refuses(() => openVault(PASSWORD, { ...blob, iterations: 2 ** 31 }), Error);
  },
};

/** From Linux, which keeps both the memory in use and the most ever used. */
function memory(field: "VmRSS" | "VmHWM"): number {
  return Number(new RegExp(`${field}:\\s+(\\d+) kB`).exec(readFileSync("/proc/self/status", "utf8"))![1]) / 1024;
}

/** The most memory the work added at any moment, not counting its input. This includes audio buffers, which heap figures leave out. */
export async function runCase(name: string): Promise<{ mb: number; seconds: number }> {
  const work = await cases[name]!();
  (globalThis as { gc?: () => void }).gc?.();
  await new Promise((resolve) => setTimeout(resolve, 100));
  // Forgets the most used so far, so that preparing the input does not count.
  writeFileSync("/proc/self/clear_refs", "5");
  const before = memory("VmRSS");
  const started = performance.now();
  await work();
  const seconds = (performance.now() - started) / 1000;
  return { mb: memory("VmHWM") - before, seconds };
}
