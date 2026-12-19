import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bytesToHex, hexToBytes } from "../src/lib/spec-bytes";
import {
  embedMessage,
  embedMessageV1Legacy,
  embedMessageV2Legacy,
} from "../src/lib/stego";
import { encodeWav } from "../src/lib/wav";

const FIXTURE_DIR = fileURLToPath(new URL("../spec/fixtures/", import.meta.url));
mkdirSync(FIXTURE_DIR, { recursive: true });

const sampleRate = 22_050;
const channels = 1;
const sampleCount = 8192;
const samples = new Int16Array(sampleCount);
for (let i = 0; i < sampleCount; i++) {
  samples[i] = (i % 23) * 97 - 1100;
}

const password = "fixture-password-cross-format";
const message = "Songseal cross-format fixture plaintext";
const entropy = {
  salt: hexToBytes("fedcba9876543210fedcba9876543210"),
  iv: hexToBytes("0102030405060708090a0b0c"),
};

const pcmHex = bytesToHex(
  new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
);

const v1 = await embedMessageV1Legacy(samples, message, password);
const v2 = await embedMessageV2Legacy(samples, message, password, { entropy });
const v3 = await embedMessage(samples, message, password, { entropy });

writeFileSync(`${FIXTURE_DIR}v1-regression.wav`, encodeWav({ sampleRate, channels, samples: v1 }));
writeFileSync(`${FIXTURE_DIR}v2-regression.wav`, encodeWav({ sampleRate, channels, samples: v2 }));
writeFileSync(`${FIXTURE_DIR}v3-regression.wav`, encodeWav({ sampleRate, channels, samples: v3 }));

const manifest = {
  fixtures: [
    {
      formatVersion: 1,
      password,
      message,
      sampleRate,
      channels,
      pcmHex,
      wavFile: "v1-regression.wav",
    },
    {
      formatVersion: 2,
      password,
      message,
      sampleRate,
      channels,
      pcmHex,
      wavFile: "v2-regression.wav",
      entropy: {
        saltHex: bytesToHex(entropy.salt),
        ivHex: bytesToHex(entropy.iv),
      },
    },
    {
      formatVersion: 3,
      password,
      message,
      sampleRate,
      channels,
      pcmHex,
      wavFile: "v3-regression.wav",
      entropy: {
        saltHex: bytesToHex(entropy.salt),
        ivHex: bytesToHex(entropy.iv),
      },
    },
  ],
};

writeFileSync(`${FIXTURE_DIR}manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${FIXTURE_DIR}{v1,v2,v3}-regression.wav and manifest.json`);