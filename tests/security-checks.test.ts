import { afterEach, describe, expect, it, vi } from "vitest";
import type { PcmAudio } from "../src/lib/wav";
import { decodeAudioFile, decodeEncodedWav, decodeEncodedWavBytes } from "../src/lib/audio-decode";
import { assertAudioFileSize, declaredChannels, isWebm, maxAudioFileBytes } from "../src/lib/audio-limits";
import { bytesToBits, crc32 } from "../src/lib/bytes";
import { AES_KEY_BYTES, encryptMessage, IV_BYTES, PBKDF2_ITERATIONS, SALT_BYTES, STEGO_KEY_BYTES } from "../src/lib/crypto";
import {
  assertContactCapacity,
  assertHistoryCapacity,
  assertMailboxHasCapacity,
  assertMessengerAggregateAttachmentBytes,
  assertMessengerAttachmentSize,
  assertRestoredVaultSize,
  assertVaultBackupImportSize,
  assertVaultMayBeSaved,
  formatStorage,
  MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES,
  MAX_MESSENGER_ATTACHMENT_BYTES,
  MAX_MESSENGER_CONTACTS,
  MAX_MESSENGER_HISTORY_ITEMS,
  MAX_MESSENGER_ITEMS_PER_MAILBOX,
  MAX_VAULT_BACKUP_BYTES,
  MAX_VAULT_BACKUP_IMPORT_BYTES,
} from "../src/lib/messenger/limits";
import { domainSeed, forEachScatterIndexKeystream, forEachScatterIndexV2, selectUniqueIndicesKeystream } from "../src/lib/prng";
import { EncryptVerificationError, runDecryptPipeline, runEncryptPipeline } from "../src/lib/songseal-pipeline";
import * as stego from "../src/lib/stego";
import { MAX_VAULT_PBKDF2_ITERATIONS, MIN_VAULT_CIPHERTEXT_BYTES, MIN_VAULT_PBKDF2_ITERATIONS } from "../src/lib/vault-kdf";
import { durationSeconds, encodeWav, isWavBuffer, parseWav, wavBitsPerSample, WavError } from "../src/lib/wav";
import { forge } from "./helpers/forged-songs";

vi.mock("../src/lib/prng", { spy: true });

vi.mock("../src/lib/stego", async (original) => {
  const real = await original<typeof stego>();
  // The real password step is tested elsewhere, and here it would only take time.
  return {
    ...real,
    embedMessage: vi.fn((samples: Int16Array, message: string, password: string) => real.embedMessage(samples, message, password, 1)),
    extractMessage: vi.fn((samples: Int16Array, password: string) => real.extractMessage(samples, password, 1)),
  };
});

const realStego = await vi.importActual<typeof stego>("../src/lib/stego");

const pcm = (length = 4000): PcmAudio => ({ sampleRate: 8000, channels: 1, samples: Int16Array.from({ length }, (_, i) => (i * 37) % 9001) });

/** Builds a WAV from named chunks. */
function riff(...chunks: [string, Uint8Array][]): Uint8Array {
  const parts = chunks.map(([id, body]) => {
    const head = Buffer.alloc(8);
    head.write(id, "latin1");
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body]);
  });
  return new Uint8Array(Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVE", "latin1"), ...parts]));
}
const fmt = encodeWav(pcm()).slice(20, 36);
const sound = new Uint8Array(8);

describe("limits, exactly at the edge", () => {
  it.each([
    ["song file", assertAudioFileSize, maxAudioFileBytes()],
    ["attachment", assertMessengerAttachmentSize, MAX_MESSENGER_ATTACHMENT_BYTES],
    ["attachments together", (size: number) => assertMessengerAggregateAttachmentBytes(size - 1, 1), MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES],
    ["backup file", assertVaultBackupImportSize, MAX_VAULT_BACKUP_IMPORT_BYTES],
    ["restored vault", assertRestoredVaultSize, MAX_VAULT_BACKUP_IMPORT_BYTES],
    ["saved vault", (size: number) => assertVaultMayBeSaved(size, 0), MAX_VAULT_BACKUP_BYTES],
    ["saved vault that was too large already", (size: number) => assertVaultMayBeSaved(size, MAX_VAULT_BACKUP_BYTES + 9), MAX_VAULT_BACKUP_BYTES + 9],
    ["inbox", (count: number) => assertMailboxHasCapacity(count - 1, "Inbox"), MAX_MESSENGER_ITEMS_PER_MAILBOX],
    ["contacts", (count: number) => assertContactCapacity(count - 1), MAX_MESSENGER_CONTACTS],
    ["history", (count: number) => assertHistoryCapacity(count - 1), MAX_MESSENGER_HISTORY_ITEMS],
    ["samples", stego.assertSampleCountWithinLimits, stego.MAX_SAMPLE_COUNT],
  ])("allows the largest %s and no more", (_, check, limit) => {
    expect(() => check(limit)).not.toThrow();
    expect(() => check(limit + 1)).toThrow();
  });

  it("refuses an empty attachment and a sample count that is not a number", () => {
    expect(() => assertMessengerAttachmentSize(1)).not.toThrow();
    expect(() => assertMessengerAttachmentSize(0)).toThrow("empty");
    for (const size of [-1, NaN, Infinity, 1.5, 2 ** 53]) {
      expect(() => assertMessengerAttachmentSize(size), `${size}`).toThrow();
      if (size < 0) continue;
      expect(() => assertMessengerAggregateAttachmentBytes(size, 1), `${size}`).toThrow();
      expect(() => assertMessengerAggregateAttachmentBytes(1, size), `${size}`).toThrow();
    }
    for (const count of [-1, NaN, Infinity]) expect(() => stego.assertSampleCountWithinLimits(count)).toThrow("could not be read");
    expect(() => stego.assertSampleCountWithinLimits(0)).not.toThrow();
  });
});

describe("storage sizes shown to the user", () => {
  it.each([[1.5, "1.5 MiB"], [10.4, "10 MiB"], [1023, "1023 MiB"], [1024, "1 GiB"], [4096, "4 GiB"]])("shows %f MiB as %s", (mib, text) => {
    expect(formatStorage(mib * 1024 * 1024)).toBe(text);
  });
});

describe("security settings", () => {
  // Changing one of these weakens the app or stops it opening existing songs, so it should never happen by accident.
  it("have the values in the specification and threat model", () => {
    expect({ PBKDF2_ITERATIONS, SALT_BYTES, IV_BYTES, AES_KEY_BYTES, STEGO_KEY_BYTES }).toEqual({
      PBKDF2_ITERATIONS: 600_000,
      SALT_BYTES: 16,
      IV_BYTES: 12,
      AES_KEY_BYTES: 32,
      STEGO_KEY_BYTES: 32,
    });
    expect([stego.MAX_SAMPLE_COUNT, stego.MOBILE_MAX_SAMPLE_COUNT, stego.MAX_MEMORY_BITMAP_BYTES]).toEqual([158_760_000, 26_460_000, 209_715_200]);
    expect([stego.HEADER_VERSION, stego.HEADER_BYTES, stego.GCM_TAG_BYTES]).toEqual([1, 42, 16]);
    expect([MIN_VAULT_PBKDF2_ITERATIONS, MAX_VAULT_PBKDF2_ITERATIONS, MIN_VAULT_CIPHERTEXT_BYTES]).toEqual([100_000, 2_000_000, 16]);
    expect([MAX_MESSENGER_CONTACTS, MAX_MESSENGER_HISTORY_ITEMS, MAX_MESSENGER_ITEMS_PER_MAILBOX]).toEqual([200, 500, 200]);
    expect([MAX_VAULT_BACKUP_BYTES, MAX_VAULT_BACKUP_IMPORT_BYTES]).toEqual([8 * 1024 * 1024, 64 * 1024 * 1024]);
    expect(MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES).toBe(4 * 1024 ** 3);
  });
});

async function withV1Header(change: (bytes: Uint8Array) => void, goodSum = true): Promise<Int16Array> {
  const header = new Uint8Array(42);
  header.set(stego.MAGIC);
  header.set([1, 1], 4);
  const view = new DataView(header.buffer);
  view.setUint32(34, 16, true);
  change(header);
  view.setUint32(38, crc32(header.subarray(0, 38)) ^ (goodSum ? 0 : 1), true);
  const { samples } = pcm(1000);
  const slots = selectUniqueIndicesKeystream(samples.length, stego.HEADER_BITS, await domainSeed("songseal.header.v1"));
  bytesToBits(header).forEach((bit, i) => (samples[slots[i]!] = (samples[slots[i]!]! & ~1) | bit));
  return samples;
}

describe("the v1 header, which anyone can write without a password", () => {
  const length = (bytes: number) => (header: Uint8Array) => new DataView(header.buffer).setUint32(34, bytes, true);
  const most = (1000 - 336) / 8;

  it("is read when every field is right", async () => {
    for (const bytes of [16, most]) {
      const samples = await withV1Header(length(bytes));
      expect((await stego.extractHeader(samples)).ciphertextLength).toBe(bytes);
      expect(await stego.peekV1MagicPresent(samples)).toBe(true);
    }
  });

  it("is not seen in an ordinary song, and a version it does not know is not taken for a wrong password", async () => {
    expect(await stego.peekV1MagicPresent(pcm(1000).samples)).toBe(false);
    expect(await stego.peekV1MagicPresent(pcm(100).samples)).toBe(false);
    const unknown = await withV1Header((header) => void (header[4] = 2));
    await expect(stego.extractMessage(unknown, "pw")).rejects.toMatchObject({ code: "INVALID" });
  });

  it.each([
    ["mark", (header: Uint8Array) => void (header[0] = 0), true, "NO_PAYLOAD"],
    ["checksum", () => {}, false, "NO_PAYLOAD"],
    ["version", (header: Uint8Array) => void (header[4] = 2), true, "INVALID"],
    ["depth", (header: Uint8Array) => void (header[5] = 2), true, "INVALID"],
    ["length, too short", length(15), true, "NO_PAYLOAD"],
    ["length, too long", length(most + 1), true, "NO_PAYLOAD"],
    ["length, far too long", length(0xffffffff), true, "NO_PAYLOAD"],
  ] as const)("is refused with a wrong %s", async (_, change, goodSum, code) => {
    await expect(stego.extractHeader(await withV1Header(change, goodSum))).rejects.toMatchObject({ code });
  });
});

describe("opening a song", () => {
  const writers = [
    ["v1", stego.embedMessageV1Legacy],
    ["v2", stego.embedMessageV2Legacy],
    ["v3", stego.embedMessageV3Legacy],
    ["v4", stego.embedMessage],
  ] as const;
  // The same word, with "é" as one character and as two.
  const composed = "caf\u00e9";
  const decomposed = "cafe\u0301";

  it.each(writers)("accepts an accented password in either form: %s", async (_, seal) => {
    for (const [sealedWith, typed] of [[composed, decomposed], [decomposed, composed], [composed, composed], [decomposed, decomposed]] as const) {
      const sealed = await seal(pcm(3000).samples, "hello", sealedWith, 1);
      expect(await stego.extractMessage(sealed, typed, 1)).toBe("hello");
    }
    const sealed = await seal(pcm(3000).samples, "hello", composed, 1);
    for (const wrong of ["cafe", "caf\u00e8", "Cafe\u0301"]) {
      await expect(stego.extractMessage(sealed, wrong, 1)).rejects.toMatchObject({ code: "AUTH_FAILED" });
    }
  });

  it.each(writers)("keeps a byte order mark at the start of the message: %s", async (_, seal) => {
    const sealed = await seal(pcm(3000).samples, "\ufeffhello", "pw", 1);
    expect(await stego.extractMessage(sealed, "pw", 1)).toBe("\ufeffhello");
  });

  it("tries the other forms only when they differ, and only after a wrong password", async () => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    const attempts = async (samples: Int16Array, password: string, code: string) => {
      derive.mockClear();
      await expect(stego.extractMessage(samples, password, 1)).rejects.toMatchObject({ code });
      return derive.mock.calls.length;
    };
    try {
      // Each form is tried with v4, v3 and v2. v1 stops earlier, at its missing header.
      expect(await attempts(pcm(3000).samples, "cafe", "AUTH_FAILED")).toBe(3);
      expect(await attempts(pcm(3000).samples, composed, "AUTH_FAILED")).toBe(6);
      expect(await attempts(pcm(3000).samples, composed + decomposed, "AUTH_FAILED")).toBe(9);
      const unknownVersion = await withV1Header((header) => void (header[4] = 2));
      expect(await attempts(unknownVersion, composed, "INVALID")).toBe(3);
    } finally {
      derive.mockRestore();
    }
  });
});

describe("the channel count of raw AAC songs", () => {
  it.each([[1, 1], [2, 2], [6, 6], [7, 8], [0, null]])("reads setting %i as %s", (setting, channels) => {
    const song = new Uint8Array(64);
    song.set([0xff, 0xf1, setting >> 2, (setting & 3) << 6]);
    expect(declaredChannels(song)).toBe(channels);
  });
});

describe("telling compressed songs apart", () => {
  it.each([["\x01vorbis", 11], ["OpusHead", 9]])("reads the channels of an Ogg song marked %o", (mark, at) => {
    const song = new Uint8Array(100);
    song.set(Buffer.from("OggS"));
    song.set(Buffer.from(mark, "latin1"), 28);
    expect(declaredChannels(song)).toBeNull();
    song[28 + at] = 6;
    expect(declaredChannels(song)).toBe(6);
  });

  it("takes a file for WebM only if all four marks are right", () => {
    const mark = [0x1a, 0x45, 0xdf, 0xa3];
    expect(isWebm(Uint8Array.from(mark))).toBe(true);
    for (const at of [0, 1, 2, 3]) expect(isWebm(Uint8Array.from(mark, (byte, i) => (i === at ? 0 : byte)))).toBe(false);
  });

  it("does not guess at a file it does not know", () => {
    for (const start of [[0x12, 0xe0], [0x12, 0xf0], [0xff, 0x12]]) {
      const song = new Uint8Array(64);
      song.set(start);
      expect(declaredChannels(song)).toBeNull();
    }
  });
});

describe("the limit on a phone", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is lower, and is not passed on to another decoder", async () => {
    vi.stubGlobal("window", { Capacitor: { isNativePlatform: () => true } });
    const wav = encodeWav({ sampleRate: 8000, channels: 1, samples: new Int16Array(stego.MOBILE_MAX_SAMPLE_COUNT / 2 + 1) });
    new DataView(wav.buffer).setUint16(32, 1, true);
    new DataView(wav.buffer).setUint16(34, 8, true);
    await expect(decodeAudioFile(new File([wav], "song.wav"))).rejects.toThrow("too long on this device");
  });
});

describe("WAV headers", () => {
  it("accepts chunks in any order, up to the last byte", () => {
    expect(parseWav(riff(["LIST", new Uint8Array(20)], ["data", sound], ["fmt ", fmt])).samples).toHaveLength(4);
    expect(wavBitsPerSample(riff(["LIST", new Uint8Array(20)], ["data", sound], ["fmt ", fmt]))).toBe(16);
  });

  it("says what is missing", () => {
    expect(() => parseWav(riff(["fmt ", fmt], ["LIST", sound]))).toThrow("missing its audio data");
    expect(() => parseWav(riff(["LIST", fmt], ["data", sound]))).toThrow("missing its format chunk");
    const extensible = new Uint8Array(24);
    extensible.set(fmt);
    extensible.set([0xfe, 0xff]);
    expect(() => parseWav(riff(["fmt ", extensible], ["data", sound]))).toThrow("extensible format chunk is incomplete");
  });

  it("needs both marks of a WAV", () => {
    const wav = encodeWav(pcm());
    expect(isWavBuffer(wav.subarray(0, 12))).toBe(true);
    expect(isWavBuffer(wav.subarray(0, 11))).toBe(false);
    for (const at of [0, 8]) {
      const broken = wav.slice();
      broken[at] = 0;
      expect(isWavBuffer(broken)).toBe(false);
      expect(wavBitsPerSample(broken)).toBeNull();
      expect(() => parseWav(broken)).toThrow("not a WAV");
      expect(() => decodeEncodedWavBytes(broken)).toThrow("upload the encoded WAV");
    }
  });

  it("gives a length only when there is one", () => {
    expect(durationSeconds(pcm(4000))).toBe(0.5);
    expect(durationSeconds({ ...pcm(), sampleRate: 0 })).toBe(0);
    expect(durationSeconds({ ...pcm(), channels: 0 })).toBe(0);
  });

  it("writes only channel counts it can read", () => {
    for (const channels of [0, 9]) expect(() => encodeWav({ ...pcm(), channels })).toThrow(WavError);
    for (const channels of [1, 8]) expect(parseWav(encodeWav({ ...pcm(), channels })).channels).toBe(channels);
  });
});

describe("sealing and opening", () => {
  it("notices any change beyond the lowest bit", () => {
    const { samples } = pcm(10);
    const changed = (by: number) => samples.map((sample, i) => (i === 9 ? sample ^ by : sample));
    expect(stego.samplesDifferOnlyInLsb(samples, changed(1))).toBe(true);
    expect(stego.samplesDifferOnlyInLsb(samples, changed(2))).toBe(false);
    expect(stego.samplesDifferOnlyInLsb(samples, samples.slice(0, 9))).toBe(false);
    expect(stego.samplesDifferOnlyInLsb(samples.slice(0, 9), samples)).toBe(false);
  });

  it("returns a WAV that opens to the same message, from samples or a file", async () => {
    const file = new File([encodeWav(pcm())], "song.wav");
    for (const input of [{ pcm: pcm() }, { file }]) {
      const { encodedWav } = await runEncryptPipeline(input, "hello", "pw");
      expect((await runDecryptPipeline(new File([encodedWav], "sealed.wav"), "pw")).message).toBe("hello");
    }
    await expect(runEncryptPipeline({}, "hello", "pw")).rejects.toThrow("required");
  });

  it("opens only 16-bit WAV files, the only kind that can hold a message", async () => {
    const wav = encodeWav(pcm());
    new DataView(wav.buffer).setUint16(34, 8, true);
    new DataView(wav.buffer).setUint16(32, 1, true);
    expect(parseWav(wav).samples.length).toBeGreaterThan(0);
    expect(() => decodeEncodedWavBytes(wav)).toThrow("16-bit WAV");
    await expect(decodeEncodedWav(new File([wav], "song.wav"))).rejects.toThrow("16-bit WAV");
  });

  it("needs a password and a message", async () => {
    await expect(stego.embedMessage(pcm().samples, "hello", "")).rejects.toMatchObject({ code: "INVALID" });
    await expect(stego.embedMessage(pcm().samples, "", "pw")).rejects.toMatchObject({ code: "INVALID" });
    await expect(stego.extractMessage(pcm().samples, "")).rejects.toMatchObject({ code: "INVALID" });
  });

  it("fills a song to its last bit and refuses one byte more", async () => {
    for (const length of [128 + 38 * 8 + 8, 1000, 1001, 1007]) {
      const { samples } = pcm(length);
      const most = "x".repeat(stego.maxMessageBytes(length));
      expect(await stego.extractMessage(await stego.embedMessage(samples, most, "pw"), "pw")).toBe(most);
      await expect(stego.embedMessage(samples, `${most}x`, "pw")).rejects.toMatchObject({ code: "CAPACITY" });
    }
    expect(stego.maxMessageBytes(128 + 38 * 8)).toBe(0);
    expect(stego.maxMessageBytes(100)).toBe(0);
    await expect(stego.extractMessage(pcm(128 + 38 * 8 - 1).samples, "pw")).rejects.toMatchObject({ code: "CAPACITY" });
  });

  it.each([["v2", realStego.embedMessageV2Legacy], ["v3", realStego.embedMessageV3Legacy]])("still opens a completely full %s song", async (_, seal) => {
    const { samples } = pcm(1000);
    const most = "x".repeat(stego.maxMessageBytes(1000));
    expect(await stego.extractMessage(await seal(samples, most, "pw", 1), "pw")).toBe(most);
  });

  it("needs a password for the old v1 encryption too", async () => {
    await expect(encryptMessage("", "hello", 1)).rejects.toThrow("password is required");
  });

  // Songseal never seals an empty message, but another program can, and these are the smallest sizes the format allows.
  it.each([2, 3, 4] as const)("opens the shortest v%i message, in the shortest song that holds one", async (version) => {
    const inner = Uint8Array.of(version, 1, 0, 0, 0, 0);
    for (const length of [128 + 38 * 8, 1000]) {
      expect(await stego.extractMessage(await forge(version, pcm(length).samples, "pw", inner, null), "pw")).toBe("");
    }
    expect([431, 432].map(stego.maxPayloadBytesV4)).toEqual([0, 38]);
  });

  it("refuses a song of the wrong length before the slow password step", async () => {
    const derive = vi.spyOn(crypto.subtle, "deriveBits");
    try {
      for (const length of [0, 127, 128, 431]) {
        await expect(stego.extractMessage(pcm(length).samples, "pw")).rejects.toMatchObject({ code: "CAPACITY" });
      }
      vi.stubGlobal("window", { Capacitor: { isNativePlatform: () => true } });
      const long = { length: stego.MOBILE_MAX_SAMPLE_COUNT + 1 } as Int16Array;
      await expect(stego.embedMessage(long, "hello", "pw")).rejects.toThrow("too long on this device");
      await expect(stego.extractMessage(long, "pw")).rejects.toThrow("too long on this device");
      expect(derive).not.toHaveBeenCalled();
    } finally {
      derive.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  // A wrong password reads a random length of up to 4 GB, so this happens on almost every wrong password.
  it.each([2, 3, 4] as const)("never sets memory aside for a v%i length the song cannot hold", async (version) => {
    const { samples } = pcm(1000);
    const most = (1000 - 128) / 8 - 4;
    for (const claimed of [most + 1, 1000, 0xffffffff]) {
      const forged = await forge(version, samples, "pw", new Uint8Array(6), claimed);
      const readers = [forEachScatterIndexKeystream, forEachScatterIndexV2].map((reader) => vi.mocked(reader).mockClear());
      await expect(stego.extractMessage(forged, "pw")).rejects.toMatchObject({ code: "AUTH_FAILED" });
      const bits = readers.flatMap((reader) => reader.mock.calls.map(([, count]) => count));
      // One look at the length for each of v4, v3 and v2, and at the start of the song for v1.
      expect(bits.length).toBeGreaterThanOrEqual(3);
      expect(Math.max(...bits), `${claimed} bytes claimed`).toBeLessThanOrEqual((most + 4) * 8);
    }
  });

  it("accepts only salts and IVs of the right length", async () => {
    for (const [salt, iv] of [[15, 12], [17, 12], [16, 11], [16, 13]] as const) {
      const entropy = { salt: new Uint8Array(salt), iv: new Uint8Array(iv) };
      await expect(realStego.embedMessage(pcm().samples, "hello", "pw", { iterations: 1, entropy })).rejects.toMatchObject({ code: "INVALID" });
    }
  });

  it("refuses to hand over a song that opens to a different message", async () => {
    vi.mocked(stego.extractMessage).mockResolvedValueOnce("hellp");
    await expect(runEncryptPipeline({ pcm: pcm() }, "hello", "pw")).rejects.toBeInstanceOf(EncryptVerificationError);
  });

  it("reports progress that only moves forward, from nothing to done", async () => {
    const wav = new File([encodeWav(pcm())], "song.wav");
    const seen: number[] = [];
    const onProgress = ({ percent }: { percent: number }) => void seen.push(percent);
    const { encodedWav } = await runEncryptPipeline({ file: wav }, "hello", "pw", { onProgress });
    expect(seen).toEqual([0, 25, 25, 35, 45, 75, 75, 88, 88, 100, 100]);
    seen.length = 0;
    await runDecryptPipeline(new File([encodedWav], "sealed.wav"), "pw", { onProgress });
    expect(seen).toEqual([0, 25, 25, 100]);
  });

  it("stops at every stage once cancelled", async () => {
    const wav = new File([encodeWav(pcm())], "song.wav");
    const sealed = new File([(await runEncryptPipeline({ pcm: pcm() }, "hello", "pw")).encodedWav], "sealed.wav");
    for (const [run, stages] of [
      [(options: object) => runEncryptPipeline({ file: wav }, "hello", "pw", options), ["decode", "derive", "embed", "wav", "verify"]],
      [(options: object) => runEncryptPipeline({ pcm: pcm() }, "hello", "pw", options), ["decode", "derive", "embed", "wav", "verify"]],
      [(options: object) => runDecryptPipeline(sealed, "pw", options), ["decode", "derive"]],
    ] as const) {
      for (const stage of stages) {
        const abort = new AbortController();
        const seen: string[] = [];
        const onProgress = (progress: { stage: string }) => {
          seen.push(progress.stage);
          if (progress.stage === stage) abort.abort();
        };
        await expect(run({ signal: abort.signal, onProgress }), stage).rejects.toMatchObject({ name: "AbortError" });
        // Nothing further may start.
        expect(seen.at(-1)).toBe(stage);
      }
    }
    const abort = new AbortController();
    const slow = new File([], "song.wav");
    slow.arrayBuffer = async () => {
      abort.abort();
      return encodeWav(pcm()).buffer;
    };
    const seen = new Set<string>();
    const work = runEncryptPipeline({ file: slow }, "hello", "pw", { signal: abort.signal, onProgress: ({ stage }) => seen.add(stage) });
    await expect(work).rejects.toMatchObject({ name: "AbortError" });
    expect([...seen]).toEqual(["decode"]);
  });
});
