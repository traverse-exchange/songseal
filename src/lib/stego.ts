import {
  bitsToBytes,
  bytesToBits,
  crc32,
  utf8Bytes,
  toArrayBuffer,
  utf8Text,
} from "./bytes";
import {
  deriveMessageKeys,
  encryptMessage,
  IV_BYTES,
  PBKDF2_ITERATIONS,
  SALT_BYTES,
} from "./crypto";
import { domainSeed, selectUniqueIndices } from "./prng";

export const MAGIC = utf8Bytes("SS01");
export const HEADER_VERSION = 1;
export const LSB_DEPTH = 1;
export const HEADER_BYTES = 42;
export const HEADER_BITS = HEADER_BYTES * 8;
export const GCM_TAG_BYTES = 16;

export class StegoError extends Error {
  readonly code: "NO_PAYLOAD" | "AUTH_FAILED" | "CAPACITY" | "INVALID";

  constructor(
    code: "NO_PAYLOAD" | "AUTH_FAILED" | "CAPACITY" | "INVALID",
    message: string,
  ) {
    super(message);
    this.name = "StegoError";
    this.code = code;
  }
}

export interface StegoHeader {
  version: number;
  lsbDepth: number;
  salt: Uint8Array;
  iv: Uint8Array;
  ciphertextLength: number;
}

function writeHeader(header: StegoHeader): Uint8Array {
  const bytes = new Uint8Array(HEADER_BYTES);
  bytes.set(MAGIC, 0);
  bytes[4] = header.version;
  bytes[5] = header.lsbDepth;
  bytes.set(header.salt, 6);
  bytes.set(header.iv, 22);
  const view = new DataView(bytes.buffer);
  view.setUint32(34, header.ciphertextLength, true);
  view.setUint32(38, crc32(bytes.subarray(0, 38)), true);
  return bytes;
}

function readHeader(bytes: Uint8Array): StegoHeader {
  if (bytes.length !== HEADER_BYTES) {
    throw new StegoError("NO_PAYLOAD", "This file does not contain a Songseal message.");
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) {
      throw new StegoError("NO_PAYLOAD", "This file does not contain a Songseal message.");
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const expectedCrc = view.getUint32(38, true);
  if (crc32(bytes.subarray(0, 38)) !== expectedCrc) {
    throw new StegoError("NO_PAYLOAD", "This file does not contain a Songseal message.");
  }
  const version = bytes[4]!;
  const lsbDepth = bytes[5]!;
  if (version !== HEADER_VERSION || lsbDepth !== LSB_DEPTH) {
    throw new StegoError("INVALID", "This Songseal message uses an unsupported format.");
  }
  return {
    version,
    lsbDepth,
    salt: bytes.slice(6, 22),
    iv: bytes.slice(22, 34),
    ciphertextLength: view.getUint32(34, true),
  };
}

function readLsb(sample: number): number {
  return sample & 1;
}

function writeLsb(sample: number, bit: number): number {
  return (sample & ~1) | (bit & 1);
}

function embedBits(samples: Int16Array, positions: Uint32Array, bits: Uint8Array): void {
  for (let i = 0; i < bits.length; i++) {
    const index = positions[i]!;
    samples[index] = writeLsb(samples[index]!, bits[i]!);
  }
}

function extractBits(samples: Int16Array, positions: Uint32Array): Uint8Array {
  const bits = new Uint8Array(positions.length);
  for (let i = 0; i < positions.length; i++) {
    bits[i] = readLsb(samples[positions[i]!]!);
  }
  return bits;
}

export function maxMessageBytes(sampleCount: number): number {
  const payloadBits = sampleCount - HEADER_BITS;
  if (payloadBits < GCM_TAG_BYTES * 8) return 0;
  return Math.floor(payloadBits / 8) - GCM_TAG_BYTES;
}

export function ciphertextFits(sampleCount: number, ciphertextLength: number): boolean {
  return HEADER_BITS + ciphertextLength * 8 <= sampleCount;
}

async function headerPositions(sampleCount: number): Promise<Uint32Array> {
  if (sampleCount < HEADER_BITS) {
    throw new StegoError("CAPACITY", "This song is too short to hold a hidden message.");
  }
  const seed = await domainSeed("songseal.header.v1");
  return selectUniqueIndices(sampleCount, HEADER_BITS, seed);
}

async function payloadPositions(
  sampleCount: number,
  ciphertextLength: number,
  stegoKey: Uint8Array,
  reserved: Uint32Array,
): Promise<Uint32Array> {
  const seed = await domainSeed("songseal.payload.v1", stegoKey);
  return selectUniqueIndices(
    sampleCount,
    ciphertextLength * 8,
    seed,
    new Set(reserved),
  );
}

export async function embedMessage(
  samples: Int16Array,
  message: string,
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<Int16Array> {
  if (!password) {
    throw new StegoError("INVALID", "A password is required.");
  }
  if (!message) {
    throw new StegoError("INVALID", "A message is required.");
  }

  const encoded = utf8Bytes(message);
  const ciphertextLength = encoded.length + GCM_TAG_BYTES;
  if (!ciphertextFits(samples.length, ciphertextLength)) {
    throw new StegoError(
      "CAPACITY",
      "This message is too large for the selected song.",
    );
  }

  const payload = await encryptMessage(password, message, iterations);
  if (payload.salt.length !== SALT_BYTES || payload.iv.length !== IV_BYTES) {
    throw new StegoError("INVALID", "Encryption produced an unexpected payload.");
  }

  const output = new Int16Array(samples);
  const header = writeHeader({
    version: HEADER_VERSION,
    lsbDepth: LSB_DEPTH,
    salt: payload.salt,
    iv: payload.iv,
    ciphertextLength: payload.ciphertext.length,
  });

  const headerSlots = await headerPositions(output.length);
  embedBits(output, headerSlots, bytesToBits(header));

  const payloadSlots = await payloadPositions(
    output.length,
    payload.ciphertext.length,
    payload.stegoKey,
    headerSlots,
  );
  embedBits(output, payloadSlots, bytesToBits(payload.ciphertext));
  return output;
}

export async function extractHeader(samples: Int16Array): Promise<StegoHeader> {
  const headerSlots = await headerPositions(samples.length);
  const headerBytes = bitsToBytes(extractBits(samples, headerSlots));
  const header = readHeader(headerBytes);
  if (
    header.ciphertextLength < GCM_TAG_BYTES ||
    !ciphertextFits(samples.length, header.ciphertextLength)
  ) {
    throw new StegoError("NO_PAYLOAD", "This file does not contain a Songseal message.");
  }
  return header;
}

export async function extractMessage(
  samples: Int16Array,
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<string> {
  if (!password) {
    throw new StegoError("INVALID", "A password is required.");
  }

  let header: StegoHeader;
  try {
    header = await extractHeader(samples);
  } catch (error) {
    if (error instanceof StegoError) throw error;
    throw new StegoError("NO_PAYLOAD", "This file does not contain a Songseal message.");
  }

  const { aesKey, stegoKey } = await deriveMessageKeys(
    password,
    header.salt,
    iterations,
  );

  const headerSlots = await headerPositions(samples.length);
  const payloadSlots = await payloadPositions(
    samples.length,
    header.ciphertextLength,
    stegoKey,
    headerSlots,
  );
  const ciphertext = bitsToBytes(extractBits(samples, payloadSlots));

  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(header.iv) },
      aesKey,
      toArrayBuffer(ciphertext),
    );
    return utf8Text(new Uint8Array(plain));
  } catch {
    throw new StegoError(
      "AUTH_FAILED",
      "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.",
    );
  }
}

export function samplesDifferOnlyInLsb(original: Int16Array, encoded: Int16Array): boolean {
  if (original.length !== encoded.length) return false;
  for (let i = 0; i < original.length; i++) {
    if ((original[i]! & ~1) !== (encoded[i]! & ~1)) return false;
  }
  return true;
}
