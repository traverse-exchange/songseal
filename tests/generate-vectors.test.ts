import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { bytesToHex, hexToBytes, sha256Hex } from "../src/lib/spec-bytes";
import {
  buildV2WirePayload,
  embedMessage,
  extractMessage,
  payloadPositionsV2,
  saltPositionsV2,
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

    const wire = await buildV2WirePayload(message, password, sampleCount, entropy);
    const encoded = await embedMessage(samples, message, password, { entropy });
    const wav = encodeWav({ sampleRate, channels, samples: encoded });
    const wavSha256 = await sha256Hex(wav);

    const saltSlots = await saltPositionsV2(sampleCount);
    const payloadSlots = await payloadPositionsV2(sampleCount, password, salt);

    const changed: { index: number; value: number }[] = [];
    for (let i = 0; i < samples.length; i++) {
      if (samples[i] !== encoded[i]) changed.push({ index: i, value: encoded[i]! });
    }

    const bodyLength = new DataView(wire.payload.buffer).getUint32(0, true);

    const vectors = {
      format: "songseal-spec-vectors",
      version: 1,
      cases: [
        {
          id: "v2-golden-short-mono",
          formatVersion: 2,
          password,
          message,
          audio: {
            sampleRate,
            channels,
            sampleCount,
            pcmHex: bytesToHex(
              new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
            ),
          },
          entropy: { saltHex, ivHex },
          innerPlaintextHex: bytesToHex(wire.innerPlaintext),
          aesCiphertextHex: bytesToHex(wire.ciphertext),
          wirePayloadPrefixHex: bytesToHex(wire.payload.subarray(0, 4 + bodyLength)),
          payloadPaddedHex: bytesToHex(wire.payload),
          saltSampleIndices: Array.from(saltSlots),
          payloadSampleIndexCount: payloadSlots.length,
          encodedSampleChangesPreview: changed.slice(0, 32),
          encodedSampleChangeCount: changed.length,
          wavSha256,
          decodedMessage: await extractMessage(encoded, password),
        },
      ],
    };

    writeFileSync(OUTPUT, `${JSON.stringify(vectors, null, 2)}\n`);
  }, 120_000);
});