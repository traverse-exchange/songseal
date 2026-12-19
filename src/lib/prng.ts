import { concatBytes, toArrayBuffer, utf8Bytes } from "./bytes";

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(data));
  return new Uint8Array(digest);
}

export async function domainSeed(label: string, key?: Uint8Array): Promise<Uint8Array> {
  const labelBytes = utf8Bytes(label);
  return sha256(key ? concatBytes(labelBytes, key) : labelBytes);
}

export class HashDrbg {
  private readonly seed: Uint8Array;
  private counter = 0;
  private block: Uint8Array = new Uint8Array(0);
  private offset = 0;

  constructor(seed: Uint8Array) {
    this.seed = seed;
  }

  private async refill(): Promise<void> {
    const counterBytes = new Uint8Array(4);
    new DataView(counterBytes.buffer).setUint32(0, this.counter, false);
    this.counter += 1;
    this.block = await sha256(concatBytes(this.seed, counterBytes));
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

export async function selectUniqueIndices(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  excluded?: Set<number>,
): Promise<Uint32Array> {
  return selectUniqueIndicesSync(sampleCount, count, seed, excluded);
}
