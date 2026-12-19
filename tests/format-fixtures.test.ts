import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hexToBytes } from "../src/lib/spec-bytes";
import {
  embedMessage,
  embedMessageV1Legacy,
  embedMessageV2Legacy,
  extractMessage,
} from "../src/lib/stego";
import { encodeWav, parseWav } from "../src/lib/wav";

interface FixtureMeta {
  formatVersion: 1 | 2 | 3;
  password: string;
  message: string;
  sampleRate: number;
  channels: number;
  pcmHex?: string;
  wavFile?: string;
  entropy?: { saltHex: string; ivHex: string };
}

const FIXTURE_DIR = fileURLToPath(new URL("../spec/fixtures/", import.meta.url));

function loadManifest(): FixtureMeta[] {
  const raw = readFileSync(`${FIXTURE_DIR}manifest.json`, "utf8");
  return (JSON.parse(raw) as { fixtures: FixtureMeta[] }).fixtures;
}

function pcmFromHex(hex: string): Int16Array {
  const bytes = hexToBytes(hex);
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
}

describe("frozen cross-format regression fixtures", () => {
  const fixtures = loadManifest();

  it.each(fixtures.map((f) => [f.formatVersion, f] as const))(
    "decrypts format v%s fixture with latest decoder",
    async (_version, meta) => {
      let samples: Int16Array;
      if (meta.wavFile) {
        const wav = readFileSync(`${FIXTURE_DIR}${meta.wavFile}`);
        samples = parseWav(new Uint8Array(wav)).samples;
      } else if (meta.pcmHex) {
        samples = pcmFromHex(meta.pcmHex);
      } else {
        throw new Error("fixture missing pcmHex or wavFile");
      }

      const roundTrip = await extractMessage(samples, meta.password);
      expect(roundTrip).toBe(meta.message);
    },
    120_000,
  );
});

describe.skipIf(!process.env.REGENERATE_FORMAT_FIXTURES)(
  "regenerate spec/fixtures (maintainers)",
  () => {
    it("is run with REGENERATE_FORMAT_FIXTURES=1", async () => {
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

      await embedMessageV1Legacy(samples, message, password);
      await embedMessageV2Legacy(samples, message, password, { entropy });
      await embedMessage(samples, message, password, { entropy });
      void encodeWav;
    });
  },
);