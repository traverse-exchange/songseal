/**
 * Opens the cases built by the independent decoder in spec/reference-decoder.
 * Its README explains each case where the app is expected to differ.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { base64ToBytes, utf8Bytes } from "../src/lib/bytes";
import { deriveMessageKeys } from "../src/lib/crypto";
import { domainSeed, selectUniqueIndicesKeystream } from "../src/lib/prng";
import { bytesToHex, hexToBytes } from "../src/lib/spec-bytes";
import { buildV4WirePayload, embedMessage, extractMessage, saltPositionsV4, StegoError } from "../src/lib/stego";
import { encodeWav, parseWav, WavError } from "../src/lib/wav";

interface Case {
  name: string;
  password: string;
  messageHex?: string;
  error?: string;
  appMessageHex?: string;
  appError?: string;
  wavBase64: string;
  resealable?: boolean;
  decrypts?: boolean;
}

const { cases, knownAnswer } = JSON.parse(
  readFileSync(new URL("../spec/v4-conformance.json", import.meta.url), "utf8"),
) as {
  cases: Case[];
  knownAnswer: {
    case: string;
    sampleCount: number;
    saltHex: string;
    ivHex: string;
    innerPlaintextHex: string;
    wireHex: string;
    saltPositions: number[];
    payloadPositions: number[];
  };
};
const entropy = () => ({ salt: hexToBytes(knownAnswer.saltHex), iv: hexToBytes(knownAnswer.ivHex) });
const text = (hex: string) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(hexToBytes(hex));

/** The unsealed audio of every case, as described by "carrier" in the file. */
function carrier(length: number): Int16Array {
  let s = 20261224;
  return Int16Array.from({ length }, () => (s = (Math.imul(s, 1103515245) + 12345) | 0) >> 18);
}

async function open(c: Case): Promise<{ message: string } | { error: string }> {
  try {
    const { samples } = parseWav(base64ToBytes(c.wavBase64));
    return { message: bytesToHex(utf8Bytes(await extractMessage(samples, c.password))) };
  } catch (error) {
    if (error instanceof WavError) return { error: "BAD_WAV" };
    if (error instanceof StegoError) return { error: error.code === "AUTH_FAILED" ? "NOT_AUTHENTIC" : error.code };
    throw error;
  }
}

describe("v4 conformance cases from the independent decoder", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(cases)("$name", async (c) => {
    const decrypt = vi.spyOn(crypto.subtle, "decrypt");
    const message = c.appMessageHex ?? (c.appError ? undefined : c.messageHex);
    expect(await open(c)).toEqual(message === undefined ? { error: c.appError ?? c.error } : { message });
    // Only the length check can tell these apart, because a wrong length also fails to decrypt.
    if (c.decrypts !== undefined) expect(decrypt).toHaveBeenCalledTimes(c.decrypts ? 1 : 0);
  }, 30_000);

  it.each(cases.filter((c) => c.resealable))("the app seals the same bytes: $name", async (c) => {
    const wav = base64ToBytes(c.wavBase64);
    const { samples, ...format } = parseWav(wav);
    const sealed = await embedMessage(carrier(samples.length), text(c.messageHex!), c.password, { entropy: entropy() });
    expect(bytesToHex(encodeWav({ ...format, samples: sealed }))).toBe(bytesToHex(wav));
  }, 30_000);

  it("matches the known answer", async () => {
    const c = cases.find(({ name }) => name === knownAnswer.case)!;
    const built = await buildV4WirePayload(text(c.messageHex!), c.password, knownAnswer.sampleCount, entropy());
    expect(bytesToHex(built.innerPlaintext)).toBe(knownAnswer.innerPlaintextHex);
    expect(bytesToHex(built.payload)).toBe(knownAnswer.wireHex);
    expect([...(await saltPositionsV4(knownAnswer.sampleCount))]).toEqual(knownAnswer.saltPositions);
    const { stegoKey } = await deriveMessageKeys(c.password, hexToBytes(knownAnswer.saltHex));
    const seed = await domainSeed("songseal.payload.v4", stegoKey);
    const { sampleCount, saltPositions, payloadPositions } = knownAnswer;
    expect([...selectUniqueIndicesKeystream(sampleCount, payloadPositions.length, seed, new Set(saltPositions))]).toEqual(payloadPositions);
  });
});
