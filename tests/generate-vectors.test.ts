import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { bytesToHex, hexToBytes, sha256Hex } from "../src/lib/spec-bytes";
import {
  buildV2WirePayload,
  buildV3WirePayload,
  embedMessage,
  embedMessageV2Legacy,
  extractMessage,
  payloadPositionsV2,
  payloadPositionsV3,
  saltPositionsV2,
  saltPositionsV3,
} from "../src/lib/stego";
import { encodeWav } from "../src/lib/wav";

const OUTPUT = fileURLToPath(new URL("../spec/test-vectors.json", import.meta.url));

describe.skipIf(!process.env.UPDATE_SPEC_VECTORS)("generate spec vectors", () => {
  it("writes spec/test-vectors.json", async () => {
    const sampleRate = 44100;
    const channels = 1;
    const sampleCount = 10_000;
    const samples = new Int16Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      samples[i] = ((i * 137 + 1000) % 2001) - 1000;
    }

    const password = "golden-test-password";
    const message = "Hello, Songseal v2!";
    const salt = hexToBytes("0123456789abcdef0123456789abcdef");
    const iv = hexToBytes("a1b2c3d4e5f60708090a0b0c");
    const entropy = { salt: salt.slice(), iv: iv.slice() };

    const saltHex = bytesToHex(entropy.salt);
    const ivHex = bytesToHex(entropy.iv);

    const pcmHex = bytesToHex(
      new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
    );
    const audio = { sampleRate, channels, sampleCount, pcmHex };

    async function caseVector(
      id: string,
      formatVersion: 2 | 3,
      wire: Awaited<ReturnType<typeof buildV2WirePayload>>,
      embed: Int16Array,
      saltSlots: Uint32Array,
      payloadSlots: Uint32Array,
    ) {
      const changed: { index: number; value: number }[] = [];
      for (let i = 0; i < samples.length; i++) {
        if (samples[i] !== embed[i]) changed.push({ index: i, value: embed[i]! });
      }
      const bodyLength = new DataView(wire.payload.buffer).getUint32(0, true);
      const wav = encodeWav({ sampleRate, channels, samples: embed });
      return {
        id,
        formatVersion,
        password,
        message: formatVersion === 3 ? "Hello, Songseal v3!" : message,
        audio,
        entropy: { saltHex, ivHex },
        innerPlaintextHex: bytesToHex(wire.innerPlaintext),
        aesCiphertextHex: bytesToHex(wire.ciphertext),
        wirePayloadPrefixHex: bytesToHex(wire.payload.subarray(0, 4 + bodyLength)),
        payloadPaddedHex: bytesToHex(wire.payload),
        saltSampleIndices: Array.from(saltSlots),
        payloadSampleIndexCount: payloadSlots.length,
        encodedSampleChangesPreview: changed.slice(0, 32),
        encodedSampleChangeCount: changed.length,
        wavSha256: await sha256Hex(wav),
        decodedMessage: await extractMessage(embed, password),
      };
    }

    const wireV2 = await buildV2WirePayload(message, password, sampleCount, entropy);
    const encodedV2 = await embedMessageV2Legacy(samples, message, password, { entropy });
    const v2Case = await caseVector(
      "v2-golden-short-mono",
      2,
      wireV2,
      encodedV2,
      await saltPositionsV2(sampleCount),
      await payloadPositionsV2(sampleCount, password, salt),
    );

    const messageV3 = "Hello, Songseal v3!";
    const wireV3 = await buildV3WirePayload(messageV3, password, sampleCount, entropy);
    const encodedV3 = await embedMessage(samples, messageV3, password, { entropy });
    const v3Case = await caseVector(
      "v3-golden-short-mono",
      3,
      wireV3,
      encodedV3,
      await saltPositionsV3(sampleCount),
      await payloadPositionsV3(sampleCount, password, salt),
    );

    const vectors = {
      format: "songseal-spec-vectors",
      version: 2,
      cases: [v2Case, v3Case],
    };

    writeFileSync(OUTPUT, `${JSON.stringify(vectors, null, 2)}\n`);
  }, 120_000);
});