import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bytesToHex, hexToBytes, sha256Hex } from "../src/lib/spec-bytes";
import {
  buildV2WirePayload,
  buildV3WirePayload,
  embedMessage,
  embedMessageV1Legacy,
  embedMessageV2Legacy,
  extractMessage,
  payloadPositionsV2,
  payloadPositionsV3,
  saltPositionsV2,
  saltPositionsV3,
} from "../src/lib/stego";
import { encodeWav, parseWav } from "../src/lib/wav";

interface VectorCase {
  id: string;
  formatVersion: number;
  password: string;
  message: string;
  audio: { sampleRate: number; channels: number; sampleCount: number; pcmHex: string };
  entropy: { saltHex: string; ivHex: string };
  innerPlaintextHex: string;
  aesCiphertextHex: string;
  wirePayloadPrefixHex: string;
  payloadPaddedHex: string;
  saltSampleIndices: number[];
  payloadSampleIndexCount: number;
  encodedSampleChangesPreview: { index: number; value: number }[];
  encodedSampleChangeCount: number;
  wavSha256: string;
  decodedMessage: string;
}

const vectors = JSON.parse(
  readFileSync(fileURLToPath(new URL("../spec/test-vectors.json", import.meta.url)), "utf8"),
) as { cases: VectorCase[] };

function pcmFromHex(hex: string): Int16Array {
  const bytes = hexToBytes(hex);
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
}

describe("golden spec test vectors", () => {
  const vector = vectors.cases.find((c) => c.id === "v2-golden-short-mono");
  expect(vector).toBeDefined();
  const v = vector!;

  const vectorV3 = vectors.cases.find((c) => c.id === "v3-golden-short-mono");
  expect(vectorV3).toBeDefined();

  it("matches cryptographic wire payload bytes", async () => {
    const samples = pcmFromHex(v.audio.pcmHex);
    const entropy = {
      salt: hexToBytes(v.entropy.saltHex),
      iv: hexToBytes(v.entropy.ivHex),
    };
    const wire = await buildV2WirePayload(v.message, v.password, samples.length, entropy);
    expect(bytesToHex(wire.innerPlaintext)).toBe(v.innerPlaintextHex);
    expect(bytesToHex(wire.ciphertext)).toBe(v.aesCiphertextHex);
    expect(bytesToHex(wire.payload)).toBe(v.payloadPaddedHex);
  }, 120_000);

  it("matches salt and payload scatter indices", async () => {
    const samples = pcmFromHex(v.audio.pcmHex);
    const salt = hexToBytes(v.entropy.saltHex);
    const saltSlots = await saltPositionsV2(samples.length);
    const payloadSlots = await payloadPositionsV2(samples.length, v.password, salt.slice());
    expect(Array.from(saltSlots)).toEqual(v.saltSampleIndices);
    expect(payloadSlots.length).toBe(v.payloadSampleIndexCount);
  }, 120_000);

  it("matches encoded WAV hash and round-trip plaintext", async () => {
    const samples = pcmFromHex(v.audio.pcmHex);
    const entropy = {
      salt: hexToBytes(v.entropy.saltHex),
      iv: hexToBytes(v.entropy.ivHex),
    };
    const encoded = await embedMessageV2Legacy(samples, v.message, v.password, { entropy });
    const wav = encodeWav({
      sampleRate: v.audio.sampleRate,
      channels: v.audio.channels,
      samples: encoded,
    });
    expect(await sha256Hex(wav)).toBe(v.wavSha256);

    const previewMatches = v.encodedSampleChangesPreview.every(
      ({ index, value }) => encoded[index] === value,
    );
    expect(previewMatches).toBe(true);

    let changeCount = 0;
    for (let i = 0; i < samples.length; i++) {
      if (samples[i] !== encoded[i]) changeCount += 1;
    }
    expect(changeCount).toBe(v.encodedSampleChangeCount);

    const roundTrip = await extractMessage(parseWav(wav).samples, v.password);
    expect(roundTrip).toBe(v.decodedMessage);
    expect(roundTrip).toBe(v.message);
  }, 120_000);

  it("matches v3 golden cryptographic wire payload bytes", async () => {
    const v3 = vectorV3!;
    const samples = pcmFromHex(v3.audio.pcmHex);
    const entropy = {
      salt: hexToBytes(v3.entropy.saltHex),
      iv: hexToBytes(v3.entropy.ivHex),
    };
    const wire = await buildV3WirePayload(v3.message, v3.password, samples.length, entropy);
    expect(bytesToHex(wire.innerPlaintext)).toBe(v3.innerPlaintextHex);
    expect(bytesToHex(wire.ciphertext)).toBe(v3.aesCiphertextHex);
    expect(bytesToHex(wire.payload)).toBe(v3.payloadPaddedHex);
  }, 120_000);

  it("matches v3 salt scatter and encoded WAV hash", async () => {
    const v3 = vectorV3!;
    const samples = pcmFromHex(v3.audio.pcmHex);
    const salt = hexToBytes(v3.entropy.saltHex);
    const saltSlots = await saltPositionsV3(samples.length);
    const payloadSlots = await payloadPositionsV3(samples.length, v3.password, salt.slice());
    expect(Array.from(saltSlots)).toEqual(v3.saltSampleIndices);
    expect(payloadSlots.length).toBe(v3.payloadSampleIndexCount);

    const encoded = await embedMessage(samples, v3.message, v3.password, {
      entropy: { salt, iv: hexToBytes(v3.entropy.ivHex) },
    });
    const wav = encodeWav({
      sampleRate: v3.audio.sampleRate,
      channels: v3.audio.channels,
      samples: encoded,
    });
    expect(await sha256Hex(wav)).toBe(v3.wavSha256);
    await expect(extractMessage(parseWav(wav).samples, v3.password)).resolves.toBe(v3.message);
  }, 120_000);

  it("still decodes legacy v1 with a separate deterministic check", async () => {
    const sampleRate = 22050;
    const channels = 1;
    const samples = new Int16Array(4096);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = (i % 17) * 100 - 800;
    }
    const password = "legacy-vector-password";
    const message = "v1-compat";
    const encoded = await embedMessageV1Legacy(samples, message, password);
    const wav = encodeWav({ sampleRate, channels, samples: encoded });
    await expect(extractMessage(parseWav(wav).samples, password)).resolves.toBe(message);
  }, 60_000);
});