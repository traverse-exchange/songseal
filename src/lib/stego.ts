import {
  bitsToBytes,
  bytesToBits,
  crc32,
  randomBytes,
  utf8Bytes,
  toArrayBuffer,
  utf8Text,
  wipe,
} from "./bytes";
import {
  deriveMessageKeys,
  encryptMessage,
  IV_BYTES,
  PBKDF2_ITERATIONS,
  SALT_BYTES,
} from "./crypto"; // encryptMessage used by v1 legacy path
import { IndexBitmap } from "./index-bitmap";
import {
  domainSeed,
  forEachScatterIndexKeystream,
  pseudoRandomPadDrbg,
  selectUniqueIndices,
  selectUniqueIndicesKeystream,
  selectUniqueIndicesSync,
  selectUniqueIndicesV1,
} from "./prng";

/** Legacy format v1 magic — absent from v2 payloads. */
export const MAGIC = utf8Bytes("SS01");
export const HEADER_VERSION = 1;
export const FORMAT_VERSION_V2 = 2;
export const FORMAT_VERSION_V3 = 3;
export const FORMAT_VERSION_V4 = 4;
/** ~30 minutes of 44.1 kHz stereo interleaved PCM — desktop upper bound for embed/extract. */
export const MAX_SAMPLE_COUNT = 158_760_000;
/** ~5 minutes stereo @ 44.1 kHz — practical mobile bound (stricter RAM/time). */
export const MOBILE_MAX_SAMPLE_COUNT = 26_460_000;
export const MAX_MEMORY_BITMAP_BYTES = 200 * 1024 * 1024;
export const LSB_DEPTH = 1;
export const HEADER_BYTES = 42;
export const HEADER_BITS = HEADER_BYTES * 8;
export const GCM_TAG_BYTES = 16;
export const SALT_BITS = SALT_BYTES * 8;
export const V2_WIRE_PREFIX_BYTES = 4;
export const V2_INNER_META_BYTES = 6;
export const V2_EMBED_OVERHEAD_BYTES =
  V2_WIRE_PREFIX_BYTES + IV_BYTES + V2_INNER_META_BYTES + GCM_TAG_BYTES;

/** v3 uses the same wire layout as v2; only scatter labels and algorithms differ. */
export const V3_EMBED_OVERHEAD_BYTES = V2_EMBED_OVERHEAD_BYTES;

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

export function isLikelyMobileRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

export function effectiveSampleLimit(): number {
  return isLikelyMobileRuntime() ? MOBILE_MAX_SAMPLE_COUNT : MAX_SAMPLE_COUNT;
}

export function assertSampleCountWithinLimits(sampleCount: number): void {
  if (!Number.isFinite(sampleCount) || sampleCount < 0) {
    throw new StegoError("INVALID", "This audio file could not be read.");
  }
  const limit = effectiveSampleLimit();
  if (sampleCount > limit) {
    const platform = limit === MOBILE_MAX_SAMPLE_COUNT ? "on this device" : "for Songseal";
    throw new StegoError(
      "CAPACITY",
      `This song is too long ${platform} (maximum ${limit.toLocaleString()} PCM samples). Try a shorter clip or lower the sample rate before sealing.`,
    );
  }
  if (sampleCount > MAX_MEMORY_BITMAP_BYTES) {
    throw new StegoError(
      "CAPACITY",
      `This song needs more working memory than available for format v3 decoding (${sampleCount.toLocaleString()} samples). Re-encode with format v4 or use a shorter clip.`,
    );
  }
}

export interface StegoHeader {
  version: number;
  lsbDepth: number;
  salt: Uint8Array;
  iv: Uint8Array;
  ciphertextLength: number;
}

function writeHeaderV1(header: StegoHeader): Uint8Array {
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

function readHeaderV1(bytes: Uint8Array): StegoHeader {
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

async function embedScatterPayload(
  samples: Int16Array,
  bitCount: number,
  payloadSeed: Uint8Array,
  saltSlots: Uint32Array,
  payload: Uint8Array,
): Promise<void> {
  const reserved = new IndexBitmap(samples.length);
  reserved.markAll(saltSlots);
  let bitPos = 0;
  await forEachScatterIndexKeystream(samples.length, bitCount, payloadSeed, reserved, (index) => {
    const byteIndex = bitPos >> 3;
    const bitInByte = 7 - (bitPos & 7);
    const bit = (payload[byteIndex]! >> bitInByte) & 1;
    samples[index] = writeLsb(samples[index]!, bit);
    bitPos += 1;
  });
}

async function extractScatterPayload(
  samples: Int16Array,
  bitCount: number,
  payloadSeed: Uint8Array,
  saltSlots: Uint32Array,
  payloadByteLength: number,
): Promise<Uint8Array> {
  const payload = new Uint8Array(payloadByteLength);
  const reserved = new IndexBitmap(samples.length);
  reserved.markAll(saltSlots);
  let bitPos = 0;
  await forEachScatterIndexKeystream(samples.length, bitCount, payloadSeed, reserved, (index) => {
    const bit = readLsb(samples[index]!);
    const byteIndex = bitPos >> 3;
    const bitInByte = 7 - (bitPos & 7);
    payload[byteIndex] = (payload[byteIndex]! & ~(1 << bitInByte)) | (bit << bitInByte);
    bitPos += 1;
  });
  return payload;
}

function sampleCountSeed(sampleCount: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, sampleCount, true);
  return buf;
}

export async function saltPositionsV2(sampleCount: number): Promise<Uint32Array> {
  assertSampleCountWithinLimits(sampleCount);
  if (sampleCount < SALT_BITS) {
    throw new StegoError("CAPACITY", "This song is too short to hold a hidden message.");
  }
  const seed = await domainSeed("songseal.salt.v2", sampleCountSeed(sampleCount));
  return selectUniqueIndices(sampleCount, SALT_BITS, seed);
}

export async function saltPositionsV3(sampleCount: number): Promise<Uint32Array> {
  assertSampleCountWithinLimits(sampleCount);
  if (sampleCount < SALT_BITS) {
    throw new StegoError("CAPACITY", "This song is too short to hold a hidden message.");
  }
  const seed = await domainSeed("songseal.salt.v3", sampleCountSeed(sampleCount));
  return selectUniqueIndicesKeystream(sampleCount, SALT_BITS, seed);
}

export async function saltPositionsV4(sampleCount: number): Promise<Uint32Array> {
  assertSampleCountWithinLimits(sampleCount);
  if (sampleCount < SALT_BITS) {
    throw new StegoError("CAPACITY", "This song is too short to hold a hidden message.");
  }
  const seed = await domainSeed("songseal.salt.v4", sampleCountSeed(sampleCount));
  return selectUniqueIndicesKeystream(sampleCount, SALT_BITS, seed);
}

async function headerPositionsV1(sampleCount: number): Promise<Uint32Array> {
  assertSampleCountWithinLimits(sampleCount);
  if (sampleCount < HEADER_BITS) {
    throw new StegoError("CAPACITY", "This song is too short to hold a hidden message.");
  }
  const seed = await domainSeed("songseal.header.v1");
  return selectUniqueIndicesV1(sampleCount, HEADER_BITS, seed);
}

async function payloadPositionsV1(
  sampleCount: number,
  ciphertextLength: number,
  stegoKey: Uint8Array,
  reserved: Uint32Array,
): Promise<Uint32Array> {
  const seed = await domainSeed("songseal.payload.v1", stegoKey);
  return selectUniqueIndicesV1(
    sampleCount,
    ciphertextLength * 8,
    seed,
    new Set(reserved),
  );
}

export function maxPayloadBytesV2(sampleCount: number): number {
  const payloadBits = sampleCount - SALT_BITS;
  if (payloadBits < V2_EMBED_OVERHEAD_BYTES * 8) return 0;
  return Math.floor(payloadBits / 8);
}

export function maxPayloadBytesV3(sampleCount: number): number {
  return maxPayloadBytesV2(sampleCount);
}

export function maxMessageBytes(sampleCount: number): number {
  const payloadBytes = maxPayloadBytesV4(sampleCount);
  return Math.max(0, payloadBytes - V4_EMBED_OVERHEAD_BYTES);
}

export function ciphertextFits(sampleCount: number, ciphertextLength: number): boolean {
  return HEADER_BITS + ciphertextLength * 8 <= sampleCount;
}

function pseudoRandomPadSync(length: number, padSeed: Uint8Array): Uint8Array {
  if (length <= 0) return new Uint8Array(0);
  let state = 0;
  for (let i = 0; i < padSeed.length; i++) {
    state = Math.imul(state ^ padSeed[i]!, 0x85eb_ca6b);
  }
  const out = new Uint8Array(length);
  let a = state | 0;
  for (let i = 0; i < length; i++) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = (t ^ (t >>> 14)) >>> 24;
  }
  return out;
}

function buildWireInnerPlaintext(message: string, formatVersion: number): Uint8Array {
  const encoded = utf8Bytes(message);
  const inner = new Uint8Array(V2_INNER_META_BYTES + encoded.length);
  inner[0] = formatVersion;
  inner[1] = LSB_DEPTH;
  new DataView(inner.buffer).setUint32(2, encoded.length, true);
  inner.set(encoded, V2_INNER_META_BYTES);
  return inner;
}

function buildV2InnerPlaintext(message: string): Uint8Array {
  return buildWireInnerPlaintext(message, FORMAT_VERSION_V2);
}

function buildV3InnerPlaintext(message: string): Uint8Array {
  return buildWireInnerPlaintext(message, FORMAT_VERSION_V3);
}

function buildV4InnerPlaintext(message: string): Uint8Array {
  return buildWireInnerPlaintext(message, FORMAT_VERSION_V4);
}

function parseV4InnerPlaintext(bytes: Uint8Array): string {
  return parseWireInnerPlaintext(bytes, FORMAT_VERSION_V4);
}

function parseWireInnerPlaintext(bytes: Uint8Array, expectedVersion: number): string {
  if (bytes.length < V2_INNER_META_BYTES) {
    throw new StegoError("INVALID", "This Songseal message uses an unsupported format.");
  }
  const version = bytes[0]!;
  const lsbDepth = bytes[1]!;
  if (version !== expectedVersion || lsbDepth !== LSB_DEPTH) {
    throw new StegoError("INVALID", "This Songseal message uses an unsupported format.");
  }
  const msgLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(2, true);
  if (V2_INNER_META_BYTES + msgLen > bytes.length) {
    throw new StegoError("AUTH_FAILED", "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.");
  }
  return utf8Text(bytes.subarray(V2_INNER_META_BYTES, V2_INNER_META_BYTES + msgLen));
}

function parseV2InnerPlaintext(bytes: Uint8Array): string {
  return parseWireInnerPlaintext(bytes, FORMAT_VERSION_V2);
}

function parseV3InnerPlaintext(bytes: Uint8Array): string {
  return parseWireInnerPlaintext(bytes, FORMAT_VERSION_V3);
}

export interface EmbedEntropy {
  salt: Uint8Array;
  iv: Uint8Array;
}

export interface EmbedOptions {
  iterations?: number;
  entropy?: EmbedEntropy;
}

async function embedMessageV2(
  samples: Int16Array,
  message: string,
  password: string,
  iterations = PBKDF2_ITERATIONS,
  entropy?: EmbedEntropy,
): Promise<Int16Array> {
  assertSampleCountWithinLimits(samples.length);
  const inner = buildV2InnerPlaintext(message);
  const ciphertextLength = inner.length + GCM_TAG_BYTES;
  const bodyLength = IV_BYTES + ciphertextLength;
  const wireLength = V2_WIRE_PREFIX_BYTES + bodyLength;
  const maxPayload = maxPayloadBytesV2(samples.length);
  if (wireLength > maxPayload) {
    throw new StegoError(
      "CAPACITY",
      "This message is too large for the selected song.",
    );
  }

  const salt = entropy?.salt ? entropy.salt.slice() : randomBytes(SALT_BYTES);
  const iv = entropy?.iv ? entropy.iv.slice() : randomBytes(IV_BYTES);
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) {
    throw new StegoError("INVALID", "Salt and IV must match the protocol lengths.");
  }
  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);

  let ciphertext: Uint8Array;
  try {
    ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: toArrayBuffer(iv) },
        aesKey,
        toArrayBuffer(inner),
      ),
    );
  } finally {
    wipe(inner);
  }

  const body = new Uint8Array(bodyLength);
  body.set(iv, 0);
  body.set(ciphertext, IV_BYTES);
  wipe(iv);
  wipe(ciphertext);

  const payload = new Uint8Array(maxPayload);
  new DataView(payload.buffer).setUint32(0, bodyLength, true);
  payload.set(body, V2_WIRE_PREFIX_BYTES);
  wipe(body);

  const padSeed = await domainSeed("songseal.pad.v2", stegoKey);
  const pad = pseudoRandomPadSync(maxPayload - wireLength, padSeed);
  payload.set(pad, wireLength);
  wipe(pad);

  const output = new Int16Array(samples);
  const saltSlots = await saltPositionsV2(output.length);
  embedBits(output, saltSlots, bytesToBits(salt));
  wipe(salt);

  const payloadSeed = await domainSeed("songseal.payload.v2", stegoKey);
  const payloadSlots = selectUniqueIndicesSync(
    output.length,
    maxPayload * 8,
    payloadSeed,
    new Set(saltSlots),
  );
  embedBits(output, payloadSlots, bytesToBits(payload));
  wipe(payload);
  wipe(stegoKey);

  return output;
}

async function extractMessageV2(
  samples: Int16Array,
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<string> {
  assertSampleCountWithinLimits(samples.length);
  const maxPayload = maxPayloadBytesV2(samples.length);
  if (maxPayload < V2_EMBED_OVERHEAD_BYTES) {
    throw new StegoError("AUTH_FAILED", "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.");
  }

  const saltSlots = await saltPositionsV2(samples.length);
  const salt = bitsToBytes(extractBits(samples, saltSlots));
  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);
  wipe(salt);

  const payloadSeed = await domainSeed("songseal.payload.v2", stegoKey);
  wipe(stegoKey);

  const prefixBits = V2_WIRE_PREFIX_BYTES * 8;
  const excluded = new Set(saltSlots);
  const prefixSlots = selectUniqueIndicesSync(samples.length, prefixBits, payloadSeed, excluded);
  const prefix = bitsToBytes(extractBits(samples, prefixSlots));
  const bodyLength = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength).getUint32(0, true);
  const minBody = IV_BYTES + V2_INNER_META_BYTES + GCM_TAG_BYTES;
  const wireLength = V2_WIRE_PREFIX_BYTES + bodyLength;
  wipe(prefix);
  if (bodyLength < minBody || wireLength > maxPayload) {
    throw new StegoError(
      "AUTH_FAILED",
      "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.",
    );
  }

  const payloadSlots = selectUniqueIndicesSync(
    samples.length,
    wireLength * 8,
    payloadSeed,
    excluded,
  );
  const payload = bitsToBytes(extractBits(samples, payloadSlots));

  const iv = payload.slice(V2_WIRE_PREFIX_BYTES, V2_WIRE_PREFIX_BYTES + IV_BYTES);
  const ciphertext = payload.slice(
    V2_WIRE_PREFIX_BYTES + IV_BYTES,
    V2_WIRE_PREFIX_BYTES + bodyLength,
  );
  wipe(payload);

  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(ciphertext),
    );
    const plainBytes = new Uint8Array(plain);
    try {
      return parseV2InnerPlaintext(plainBytes);
    } finally {
      wipe(plainBytes);
    }
  } catch {
    throw new StegoError(
      "AUTH_FAILED",
      "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.",
    );
  } finally {
    wipe(iv);
    wipe(ciphertext);
  }
}

async function embedMessageV3(
  samples: Int16Array,
  message: string,
  password: string,
  iterations = PBKDF2_ITERATIONS,
  entropy?: EmbedEntropy,
): Promise<Int16Array> {
  assertSampleCountWithinLimits(samples.length);
  const inner = buildV3InnerPlaintext(message);
  const ciphertextLength = inner.length + GCM_TAG_BYTES;
  const bodyLength = IV_BYTES + ciphertextLength;
  const wireLength = V2_WIRE_PREFIX_BYTES + bodyLength;
  const maxPayload = maxPayloadBytesV3(samples.length);
  if (wireLength > maxPayload) {
    throw new StegoError(
      "CAPACITY",
      "This message is too large for the selected song.",
    );
  }

  const salt = entropy?.salt ? entropy.salt.slice() : randomBytes(SALT_BYTES);
  const iv = entropy?.iv ? entropy.iv.slice() : randomBytes(IV_BYTES);
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) {
    throw new StegoError("INVALID", "Salt and IV must match the protocol lengths.");
  }
  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);

  let ciphertext: Uint8Array;
  try {
    ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: toArrayBuffer(iv) },
        aesKey,
        toArrayBuffer(inner),
      ),
    );
  } finally {
    wipe(inner);
  }

  const body = new Uint8Array(bodyLength);
  body.set(iv, 0);
  body.set(ciphertext, IV_BYTES);
  wipe(iv);
  wipe(ciphertext);

  const payload = new Uint8Array(maxPayload);
  new DataView(payload.buffer).setUint32(0, bodyLength, true);
  payload.set(body, V2_WIRE_PREFIX_BYTES);
  wipe(body);

  const padSeed = await domainSeed("songseal.pad.v3", stegoKey);
  const pad = await pseudoRandomPadDrbg(maxPayload - wireLength, padSeed);
  payload.set(pad, wireLength);
  wipe(pad);

  const output = new Int16Array(samples);
  const saltSlots = await saltPositionsV3(output.length);
  embedBits(output, saltSlots, bytesToBits(salt));
  wipe(salt);

  const payloadSeed = await domainSeed("songseal.payload.v3", stegoKey);
  await embedScatterPayload(output, maxPayload * 8, payloadSeed, saltSlots, payload);
  wipe(payload);
  wipe(stegoKey);

  return output;
}

export const V4_EMBED_OVERHEAD_BYTES = V2_EMBED_OVERHEAD_BYTES;

export function maxPayloadBytesV4(sampleCount: number): number {
  return maxPayloadBytesV2(sampleCount);
}

async function embedMessageV4(
  samples: Int16Array,
  message: string,
  password: string,
  iterations = PBKDF2_ITERATIONS,
  entropy?: EmbedEntropy,
): Promise<Int16Array> {
  assertSampleCountWithinLimits(samples.length);
  const inner = buildV4InnerPlaintext(message);
  const ciphertextLength = inner.length + GCM_TAG_BYTES;
  const bodyLength = IV_BYTES + ciphertextLength;
  const wireLength = V2_WIRE_PREFIX_BYTES + bodyLength;
  const maxPayload = maxPayloadBytesV4(samples.length);
  if (wireLength > maxPayload) {
    throw new StegoError("CAPACITY", "This message is too large for the selected song.");
  }

  const salt = entropy?.salt ? entropy.salt.slice() : randomBytes(SALT_BYTES);
  const iv = entropy?.iv ? entropy.iv.slice() : randomBytes(IV_BYTES);
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) {
    throw new StegoError("INVALID", "Salt and IV must match the protocol lengths.");
  }
  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);

  let ciphertext: Uint8Array;
  try {
    ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: toArrayBuffer(iv) },
        aesKey,
        toArrayBuffer(inner),
      ),
    );
  } finally {
    wipe(inner);
  }

  const body = new Uint8Array(bodyLength);
  body.set(iv, 0);
  body.set(ciphertext, IV_BYTES);
  wipe(iv);
  wipe(ciphertext);

  const payload = new Uint8Array(wireLength);
  new DataView(payload.buffer).setUint32(0, bodyLength, true);
  payload.set(body, V2_WIRE_PREFIX_BYTES);
  wipe(body);

  const output = new Int16Array(samples);
  const saltSlots = await saltPositionsV4(output.length);
  embedBits(output, saltSlots, bytesToBits(salt));
  wipe(salt);

  const payloadSeed = await domainSeed("songseal.payload.v4", stegoKey);
  await embedScatterPayload(output, wireLength * 8, payloadSeed, saltSlots, payload);
  wipe(payload);
  wipe(stegoKey);

  return output;
}

async function extractMessageV4(
  samples: Int16Array,
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<string> {
  assertSampleCountWithinLimits(samples.length);
  const maxPayload = maxPayloadBytesV4(samples.length);
  if (maxPayload < V4_EMBED_OVERHEAD_BYTES) {
    throw new StegoError("AUTH_FAILED", "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.");
  }

  const saltSlots = await saltPositionsV4(samples.length);
  const salt = bitsToBytes(extractBits(samples, saltSlots));
  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);
  wipe(salt);

  const payloadSeed = await domainSeed("songseal.payload.v4", stegoKey);
  wipe(stegoKey);

  const prefix = await extractScatterPayload(samples, 32, payloadSeed, saltSlots, V2_WIRE_PREFIX_BYTES);
  const bodyLength = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength).getUint32(0, true);
  const minBody = IV_BYTES + V2_INNER_META_BYTES + GCM_TAG_BYTES;
  const wireLength = V2_WIRE_PREFIX_BYTES + bodyLength;
  if (bodyLength < minBody || wireLength > maxPayload) {
    wipe(prefix);
    throw new StegoError(
      "AUTH_FAILED",
      "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.",
    );
  }

  const payload = await extractScatterPayload(
    samples,
    wireLength * 8,
    payloadSeed,
    saltSlots,
    wireLength,
  );
  wipe(prefix);

  const iv = payload.slice(V2_WIRE_PREFIX_BYTES, V2_WIRE_PREFIX_BYTES + IV_BYTES);
  const ciphertext = payload.slice(
    V2_WIRE_PREFIX_BYTES + IV_BYTES,
    V2_WIRE_PREFIX_BYTES + bodyLength,
  );
  wipe(payload);

  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(ciphertext),
    );
    const plainBytes = new Uint8Array(plain);
    try {
      return parseV4InnerPlaintext(plainBytes);
    } finally {
      wipe(plainBytes);
    }
  } catch {
    throw new StegoError(
      "AUTH_FAILED",
      "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.",
    );
  } finally {
    wipe(iv);
    wipe(ciphertext);
  }
}

async function extractMessageV3(
  samples: Int16Array,
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<string> {
  assertSampleCountWithinLimits(samples.length);
  const maxPayload = maxPayloadBytesV3(samples.length);
  if (maxPayload < V3_EMBED_OVERHEAD_BYTES) {
    throw new StegoError("AUTH_FAILED", "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.");
  }

  const saltSlots = await saltPositionsV3(samples.length);
  const salt = bitsToBytes(extractBits(samples, saltSlots));
  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);
  wipe(salt);

  const payloadSeed = await domainSeed("songseal.payload.v3", stegoKey);
  wipe(stegoKey);

  const headerPrefix = await extractScatterPayload(
    samples,
    V2_WIRE_PREFIX_BYTES * 8,
    payloadSeed,
    saltSlots,
    V2_WIRE_PREFIX_BYTES,
  );
  const bodyLength = new DataView(
    headerPrefix.buffer,
    headerPrefix.byteOffset,
    headerPrefix.byteLength,
  ).getUint32(0, true);
  const minBody = IV_BYTES + V2_INNER_META_BYTES + GCM_TAG_BYTES;
  const wireLength = V2_WIRE_PREFIX_BYTES + bodyLength;
  wipe(headerPrefix);
  if (bodyLength < minBody || wireLength > maxPayload) {
    throw new StegoError(
      "AUTH_FAILED",
      "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.",
    );
  }

  const payload = await extractScatterPayload(
    samples,
    wireLength * 8,
    payloadSeed,
    saltSlots,
    wireLength,
  );

  const iv = payload.slice(V2_WIRE_PREFIX_BYTES, V2_WIRE_PREFIX_BYTES + IV_BYTES);
  const ciphertext = payload.slice(
    V2_WIRE_PREFIX_BYTES + IV_BYTES,
    V2_WIRE_PREFIX_BYTES + bodyLength,
  );
  wipe(payload);

  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(ciphertext),
    );
    const plainBytes = new Uint8Array(plain);
    try {
      return parseV3InnerPlaintext(plainBytes);
    } finally {
      wipe(plainBytes);
    }
  } catch {
    throw new StegoError(
      "AUTH_FAILED",
      "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.",
    );
  } finally {
    wipe(iv);
    wipe(ciphertext);
  }
}

async function embedMessageV1(
  samples: Int16Array,
  message: string,
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<Int16Array> {
  assertSampleCountWithinLimits(samples.length);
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
  const header = writeHeaderV1({
    version: HEADER_VERSION,
    lsbDepth: LSB_DEPTH,
    salt: payload.salt,
    iv: payload.iv,
    ciphertextLength: payload.ciphertext.length,
  });

  const headerSlots = await headerPositionsV1(output.length);
  embedBits(output, headerSlots, bytesToBits(header));

  const payloadSlots = await payloadPositionsV1(
    output.length,
    payload.ciphertext.length,
    payload.stegoKey,
    headerSlots,
  );
  embedBits(output, payloadSlots, bytesToBits(payload.ciphertext));
  wipe(payload.stegoKey);
  return output;
}

export async function peekV1MagicPresent(samples: Int16Array): Promise<boolean> {
  assertSampleCountWithinLimits(samples.length);
  if (samples.length < HEADER_BITS) {
    return false;
  }
  const headerSlots = await headerPositionsV1(samples.length);
  const headerBytes = bitsToBytes(extractBits(samples, headerSlots));
  if (headerBytes.length < MAGIC.length) {
    return false;
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (headerBytes[i] !== MAGIC[i]) {
      return false;
    }
  }
  return true;
}

async function extractMessageV1(
  samples: Int16Array,
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<string> {
  assertSampleCountWithinLimits(samples.length);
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

  const headerSlots = await headerPositionsV1(samples.length);
  const payloadSlots = await payloadPositionsV1(
    samples.length,
    header.ciphertextLength,
    stegoKey,
    headerSlots,
  );
  wipe(stegoKey);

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
  } finally {
    wipe(ciphertext);
  }
}

export async function embedMessage(
  samples: Int16Array,
  message: string,
  password: string,
  iterationsOrOptions: number | EmbedOptions = PBKDF2_ITERATIONS,
  entropy?: EmbedEntropy,
): Promise<Int16Array> {
  if (!password) {
    throw new StegoError("INVALID", "A password is required.");
  }
  if (!message) {
    throw new StegoError("INVALID", "A message is required.");
  }
  const options: EmbedOptions =
    typeof iterationsOrOptions === "number"
      ? { iterations: iterationsOrOptions, entropy }
      : iterationsOrOptions;
  return embedMessageV4(
    samples,
    message,
    password,
    options.iterations ?? PBKDF2_ITERATIONS,
    options.entropy,
  );
}

/** Build the v2 wire payload bytes (padded) without embedding — for spec test vectors. */
export async function buildV2WirePayload(
  message: string,
  password: string,
  sampleCount: number,
  entropy: EmbedEntropy,
  iterations = PBKDF2_ITERATIONS,
): Promise<{ payload: Uint8Array; salt: Uint8Array; iv: Uint8Array; ciphertext: Uint8Array; innerPlaintext: Uint8Array }> {
  const innerPlaintext = buildV2InnerPlaintext(message);
  const ciphertextLength = innerPlaintext.length + GCM_TAG_BYTES;
  const bodyLength = IV_BYTES + ciphertextLength;
  const wireLength = V2_WIRE_PREFIX_BYTES + bodyLength;
  const maxPayload = maxPayloadBytesV2(sampleCount);
  if (wireLength > maxPayload) {
    throw new StegoError("CAPACITY", "This message is too large for the selected song.");
  }

  const { salt, iv } = entropy;
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) {
    throw new StegoError("INVALID", "Salt and IV must match the protocol lengths.");
  }

  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(innerPlaintext),
    ),
  );

  const body = new Uint8Array(bodyLength);
  body.set(iv, 0);
  body.set(ciphertext, IV_BYTES);

  const payload = new Uint8Array(maxPayload);
  new DataView(payload.buffer).setUint32(0, bodyLength, true);
  payload.set(body, V2_WIRE_PREFIX_BYTES);

  const padSeed = await domainSeed("songseal.pad.v2", stegoKey);
  const pad = pseudoRandomPadSync(maxPayload - wireLength, padSeed);
  payload.set(pad, wireLength);
  wipe(stegoKey);
  wipe(pad);

  return {
    payload,
    salt: salt.slice(),
    iv: iv.slice(),
    ciphertext: ciphertext.slice(),
    innerPlaintext: innerPlaintext.slice(),
  };
}

/** Build the v3 wire payload bytes (padded) without embedding — for spec test vectors. */
export async function buildV3WirePayload(
  message: string,
  password: string,
  sampleCount: number,
  entropy: EmbedEntropy,
  iterations = PBKDF2_ITERATIONS,
): Promise<{ payload: Uint8Array; salt: Uint8Array; iv: Uint8Array; ciphertext: Uint8Array; innerPlaintext: Uint8Array }> {
  const innerPlaintext = buildV3InnerPlaintext(message);
  const ciphertextLength = innerPlaintext.length + GCM_TAG_BYTES;
  const bodyLength = IV_BYTES + ciphertextLength;
  const wireLength = V2_WIRE_PREFIX_BYTES + bodyLength;
  const maxPayload = maxPayloadBytesV3(sampleCount);
  if (wireLength > maxPayload) {
    throw new StegoError("CAPACITY", "This message is too large for the selected song.");
  }

  const { salt, iv } = entropy;
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) {
    throw new StegoError("INVALID", "Salt and IV must match the protocol lengths.");
  }

  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(innerPlaintext),
    ),
  );

  const body = new Uint8Array(bodyLength);
  body.set(iv, 0);
  body.set(ciphertext, IV_BYTES);

  const payload = new Uint8Array(maxPayload);
  new DataView(payload.buffer).setUint32(0, bodyLength, true);
  payload.set(body, V2_WIRE_PREFIX_BYTES);

  const padSeed = await domainSeed("songseal.pad.v3", stegoKey);
  const pad = await pseudoRandomPadDrbg(maxPayload - wireLength, padSeed);
  payload.set(pad, wireLength);
  wipe(stegoKey);
  wipe(pad);

  return {
    payload,
    salt: salt.slice(),
    iv: iv.slice(),
    ciphertext: ciphertext.slice(),
    innerPlaintext: innerPlaintext.slice(),
  };
}

/** Build the v4 wire payload bytes without embedding — for spec test vectors and fixtures. */
export async function buildV4WirePayload(
  message: string,
  password: string,
  sampleCount: number,
  entropy: EmbedEntropy,
  iterations = PBKDF2_ITERATIONS,
): Promise<{ payload: Uint8Array; salt: Uint8Array; iv: Uint8Array; ciphertext: Uint8Array; innerPlaintext: Uint8Array }> {
  const innerPlaintext = buildV4InnerPlaintext(message);
  const ciphertextLength = innerPlaintext.length + GCM_TAG_BYTES;
  const bodyLength = IV_BYTES + ciphertextLength;
  const wireLength = V2_WIRE_PREFIX_BYTES + bodyLength;
  const maxPayload = maxPayloadBytesV4(sampleCount);
  if (wireLength > maxPayload) {
    throw new StegoError("CAPACITY", "This message is too large for the selected song.");
  }

  const { salt, iv } = entropy;
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) {
    throw new StegoError("INVALID", "Salt and IV must match the protocol lengths.");
  }

  const { aesKey, stegoKey } = await deriveMessageKeys(password, salt, iterations);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(innerPlaintext),
    ),
  );

  const body = new Uint8Array(bodyLength);
  body.set(iv, 0);
  body.set(ciphertext, IV_BYTES);

  const payload = new Uint8Array(wireLength);
  new DataView(payload.buffer).setUint32(0, bodyLength, true);
  payload.set(body, V2_WIRE_PREFIX_BYTES);
  wipe(stegoKey);

  return {
    payload,
    salt: salt.slice(),
    iv: iv.slice(),
    ciphertext: ciphertext.slice(),
    innerPlaintext: innerPlaintext.slice(),
  };
}

export async function payloadPositionsV3(
  sampleCount: number,
  password: string,
  salt: Uint8Array,
  iterations = PBKDF2_ITERATIONS,
): Promise<Uint32Array> {
  const maxPayload = maxPayloadBytesV3(sampleCount);
  const { stegoKey } = await deriveMessageKeys(password, salt, iterations);
  const saltSlots = await saltPositionsV3(sampleCount);
  const payloadSeed = await domainSeed("songseal.payload.v3", stegoKey);
  const positions = await selectUniqueIndicesKeystream(
    sampleCount,
    maxPayload * 8,
    payloadSeed,
    new Set(saltSlots),
  );
  wipe(stegoKey);
  return positions;
}

export async function payloadPositionsV2(
  sampleCount: number,
  password: string,
  salt: Uint8Array,
  iterations = PBKDF2_ITERATIONS,
): Promise<Uint32Array> {
  const maxPayload = maxPayloadBytesV2(sampleCount);
  const { stegoKey } = await deriveMessageKeys(password, salt, iterations);
  const saltSlots = await saltPositionsV2(sampleCount);
  const payloadSeed = await domainSeed("songseal.payload.v2", stegoKey);
  const positions = selectUniqueIndicesSync(
    sampleCount,
    maxPayload * 8,
    payloadSeed,
    new Set(saltSlots),
  );
  wipe(stegoKey);
  return positions;
}

export async function extractHeader(samples: Int16Array): Promise<StegoHeader> {
  const headerSlots = await headerPositionsV1(samples.length);
  const headerBytes = bitsToBytes(extractBits(samples, headerSlots));
  const header = readHeaderV1(headerBytes);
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

  const tryFormats: Array<() => Promise<string>> = [
    () => extractMessageV4(samples, password, iterations),
    () => extractMessageV3(samples, password, iterations),
    () => extractMessageV2(samples, password, iterations),
    async () => {
      if (!(await peekV1MagicPresent(samples))) {
        throw new StegoError("NO_PAYLOAD", "This file does not contain a Songseal message.");
      }
      return extractMessageV1(samples, password, iterations);
    },
  ];

  let lastAuth: StegoError | null = null;
  for (const attempt of tryFormats) {
    try {
      return await attempt();
    } catch (error) {
      if (error instanceof StegoError && error.code === "INVALID") {
        throw error;
      }
      if (error instanceof StegoError && error.code === "AUTH_FAILED") {
        lastAuth = error;
        continue;
      }
      if (error instanceof StegoError && error.code === "NO_PAYLOAD") {
        lastAuth = new StegoError(
          "AUTH_FAILED",
          "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.",
        );
        continue;
      }
      lastAuth = new StegoError(
        "AUTH_FAILED",
        "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.",
      );
    }
  }
  throw lastAuth ?? new StegoError("NO_PAYLOAD", "This file does not contain a Songseal message.");
}

/** Extract one LSB per sample (for tests and indistinguishability checks). */
export function extractLsbStream(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    out[i] = readLsb(samples[i]!);
  }
  return out;
}

/** Format v2 encoder retained for golden vectors and compatibility tests. */
export async function embedMessageV3Legacy(
  samples: Int16Array,
  message: string,
  password: string,
  iterationsOrOptions: number | EmbedOptions = PBKDF2_ITERATIONS,
  entropy?: EmbedEntropy,
): Promise<Int16Array> {
  if (!password || !message) {
    throw new StegoError("INVALID", "A password and message are required.");
  }
  const options: EmbedOptions =
    typeof iterationsOrOptions === "number"
      ? { iterations: iterationsOrOptions, entropy }
      : iterationsOrOptions;
  return embedMessageV3(
    samples,
    message,
    password,
    options.iterations ?? PBKDF2_ITERATIONS,
    options.entropy,
  );
}

export async function embedMessageV2Legacy(
  samples: Int16Array,
  message: string,
  password: string,
  iterationsOrOptions: number | EmbedOptions = PBKDF2_ITERATIONS,
  entropy?: EmbedEntropy,
): Promise<Int16Array> {
  if (!password || !message) {
    throw new StegoError("INVALID", "A password and message are required.");
  }
  const options: EmbedOptions =
    typeof iterationsOrOptions === "number"
      ? { iterations: iterationsOrOptions, entropy }
      : iterationsOrOptions;
  return embedMessageV2(
    samples,
    message,
    password,
    options.iterations ?? PBKDF2_ITERATIONS,
    options.entropy,
  );
}

/** Legacy v1 encoder retained for tests that compare formats. */
export async function embedMessageV1Legacy(
  samples: Int16Array,
  message: string,
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<Int16Array> {
  if (!password || !message) {
    throw new StegoError("INVALID", "A password and message are required.");
  }
  return embedMessageV1(samples, message, password, iterations);
}

export function samplesDifferOnlyInLsb(original: Int16Array, encoded: Int16Array): boolean {
  if (original.length !== encoded.length) return false;
  for (let i = 0; i < original.length; i++) {
    if ((original[i]! & ~1) !== (encoded[i]! & ~1)) return false;
  }
  return true;
}

export function bufferContainsAscii(haystack: Uint8Array, needle: string): boolean {
  const n = utf8Bytes(needle);
  outer: for (let i = 0; i <= haystack.length - n.length; i++) {
    for (let j = 0; j < n.length; j++) {
      if (haystack[i + j] !== n[j]) continue outer;
    }
    return true;
  }
  return false;
}