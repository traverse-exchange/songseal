import { concatBytes, toArrayBuffer, utf8Bytes } from "./bytes";
import { IndexBitmap } from "./index-bitmap";

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(data));
  return new Uint8Array(digest);
}

export async function domainSeed(label: string, key?: Uint8Array): Promise<Uint8Array> {
  const labelBytes = utf8Bytes(label);
  return sha256(key ? concatBytes(labelBytes, key) : labelBytes);
}

const DRBG_BATCH_BLOCKS = 64;

export class HashDrbg {
  private readonly seed: Uint8Array;
  private counter = 0;
  private block: Uint8Array = new Uint8Array(0);
  private offset = 0;
  private pending: Uint8Array[] = [];

  constructor(seed: Uint8Array) {
    this.seed = seed;
  }

  private async generateBlock(counter: number): Promise<Uint8Array> {
    const counterBytes = new Uint8Array(4);
    new DataView(counterBytes.buffer).setUint32(0, counter, false);
    return sha256(concatBytes(this.seed, counterBytes));
  }

  private async replenish(): Promise<void> {
    if (this.pending.length > 0) return;
    const start = this.counter;
    this.counter += DRBG_BATCH_BLOCKS;
    const blocks = await Promise.all(
      Array.from({ length: DRBG_BATCH_BLOCKS }, (_, i) => this.generateBlock(start + i)),
    );
    this.pending = blocks;
  }

  private async refill(): Promise<void> {
    await this.replenish();
    this.block = this.pending.shift()!;
    this.offset = 0;
  }

  async nextUint32(): Promise<number> {
    if (this.offset + 4 > this.block.length) {
      await this.refill();
    }
    const view = new DataView(
      this.block.buffer,
      this.block.byteOffset + this.offset,
      4,
    );
    this.offset += 4;
    return view.getUint32(0, false);
  }

  async nextIndex(maxExclusive: number): Promise<number> {
    if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
      throw new Error("Index range must be a positive integer.");
    }
    if (maxExclusive === 1) return 0;
    const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive;
    while (true) {
      const value = await this.nextUint32();
      if (value < limit) {
        return value % maxExclusive;
      }
    }
  }
}

function seedToMulberryState(seed: Uint8Array): number {
  let state = 0;
  for (let i = 0; i < seed.length; i++) {
    state = Math.imul(state ^ seed[i]!, 0x9e3779b1);
  }
  return state | 0;
}

function mulberry32(state: number): () => number {
  let a = state;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

/** Format v2 scatter (mulberry32 from folded SHA-256 seed). */
export function selectUniqueIndicesSync(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  excluded?: Set<number>,
): Uint32Array {
  const reserved = excluded?.size ?? 0;
  if (count < 0 || sampleCount < 0) {
    throw new Error("Sample counts must be non-negative.");
  }
  if (count + reserved > sampleCount) {
    throw new Error("This song is too short to hold the hidden message.");
  }

  const next = mulberry32(seedToMulberryState(seed));
  const chosen = new Set<number>();
  const out = new Uint32Array(count);
  let filled = 0;
  let draws = 0;
  const maxDraws = Math.max(10_000, count * 64 + sampleCount);

  while (filled < count && draws < maxDraws) {
    draws += 1;
    const index = Math.floor(next() * sampleCount);
    if (chosen.has(index) || excluded?.has(index)) continue;
    chosen.add(index);
    out[filled] = index;
    filled += 1;
  }

  if (filled < count) {
    for (let index = 0; index < sampleCount && filled < count; index++) {
      if (chosen.has(index) || excluded?.has(index)) continue;
      chosen.add(index);
      out[filled] = index;
      filled += 1;
    }
  }

  if (filled < count) {
    throw new Error("Unable to scatter the hidden bits across this song.");
  }
  return out;
}

function isNodeRuntime(): boolean {
  return typeof process !== "undefined" && Boolean(process.versions?.node);
}

export async function pseudoRandomPadDrbg(length: number, padSeed: Uint8Array): Promise<Uint8Array> {
  if (length <= 0) return new Uint8Array(0);
  const drbg = new HashDrbg(padSeed);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = (await drbg.nextUint32()) & 0xff;
  }
  return out;
}

export async function forEachScatterIndexKeystream(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  reserved: IndexBitmap,
  onIndex: (index: number, position: number) => void | Promise<void>,
): Promise<void> {
  if (count < 0 || sampleCount < 0) {
    throw new Error("Sample counts must be non-negative.");
  }
  if (count > sampleCount) {
    throw new Error("This song is too short to hold the hidden message.");
  }

  if (isNodeRuntime()) {
    const { forEachScatterIndexKeystreamSyncNode } = await import("./prng-node");
    forEachScatterIndexKeystreamSyncNode(sampleCount, count, seed, reserved, onIndex);
    return;
  }

  const drbg = new HashDrbg(seed);
  let filled = 0;
  let draws = 0;
  const maxDraws = Math.max(10_000, count * 64 + sampleCount);

  while (filled < count && draws < maxDraws) {
    draws += 1;
    const index = await drbg.nextIndex(sampleCount);
    if (reserved.has(index)) continue;
    reserved.mark(index);
    await onIndex(index, filled);
    filled += 1;
  }

  if (filled < count) {
    for (let index = 0; index < sampleCount && filled < count; index++) {
      if (reserved.has(index)) continue;
      reserved.mark(index);
      await onIndex(index, filled);
      filled += 1;
    }
  }

  if (filled < count) {
    throw new Error("Unable to scatter the hidden bits across this song.");
  }
}

/** SHA-256 counter DRBG index selection (legacy v1 + format v3). */
async function selectUniqueIndicesHashDrbg(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  excluded?: Set<number>,
): Promise<Uint32Array> {
  const reserved = excluded?.size ?? 0;
  if (count < 0 || sampleCount < 0) {
    throw new Error("Sample counts must be non-negative.");
  }
  if (count + reserved > sampleCount) {
    throw new Error("This song is too short to hold the hidden message.");
  }

  const bitmap = new IndexBitmap(sampleCount);
  if (excluded) {
    for (const index of excluded) bitmap.mark(index);
  }

  if (isNodeRuntime()) {
    const { selectUniqueIndicesHashDrbgSyncNode } = await import("./prng-node");
    return selectUniqueIndicesHashDrbgSyncNode(sampleCount, count, seed, bitmap, reserved);
  }

  const out = new Uint32Array(count);
  await forEachScatterIndexKeystream(sampleCount, count, seed, bitmap, (index, position) => {
    out[position] = index;
  });
  return out;
}

/** Legacy format v1 scatter (SHA-256 counter DRBG over the full domain seed). */
export async function selectUniqueIndicesV1(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  excluded?: Set<number>,
): Promise<Uint32Array> {
  return selectUniqueIndicesHashDrbg(sampleCount, count, seed, excluded);
}

/**
 * Format v3 scatter: SHA-256 counter keystream (`HashDrbg`) over the full domain seed
 * (memory bounded — `Set` size is O(count), not O(sampleCount)).
 */
export async function selectUniqueIndicesKeystream(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  excluded?: Set<number>,
): Promise<Uint32Array> {
  return selectUniqueIndicesHashDrbg(sampleCount, count, seed, excluded);
}

export async function selectUniqueIndices(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  excluded?: Set<number>,
): Promise<Uint32Array> {
  return selectUniqueIndicesSync(sampleCount, count, seed, excluded);
}