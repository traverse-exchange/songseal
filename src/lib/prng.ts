import { concatBytes, toArrayBuffer, utf8Bytes } from "./bytes";
import { IndexBitmap } from "./index-bitmap";
import { Sha256Counter } from "./sha256-counter";

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(data));
  return new Uint8Array(digest);
}

export async function domainSeed(label: string, key?: Uint8Array): Promise<Uint8Array> {
  const labelBytes = utf8Bytes(label);
  return sha256(key ? concatBytes(labelBytes, key) : labelBytes);
}

/** Random numbers from SHA-256(seed ‖ uint32_be(counter)) for counter = 0, 1, 2 and so on. */
export class HashDrbg {
  private readonly hash: Sha256Counter;
  private counter = 0;
  private word = 8;

  constructor(seed: Uint8Array) {
    this.hash = new Sha256Counter(seed);
  }

  nextUint32(): number {
    if (this.word === 8) {
      this.hash.digest(this.counter++);
      this.word = 0;
    }
    return this.hash.words[this.word++]!;
  }

  wipe(): void {
    this.hash.wipe();
  }
}

const DRAWS_AT_ONCE = 4096;

/**
 * Picks samples in the order `draw` gives them, passing over any that are taken, until `count` are picked.
 * Marks each one as taken. `draw` fills a list instead of giving one at a time, because filling a song to the last
 * sample takes about twenty draws for each one, and calling a function for each draw doubles the time.
 */
function scatter(
  sampleCount: number,
  count: number,
  taken: IndexBitmap,
  draw: (into: Uint32Array) => void,
  onIndex: (index: number, position: number) => void,
): void {
  if (count < 0 || sampleCount < 0) {
    throw new Error("Sample counts must be non-negative.");
  }
  if (count > sampleCount) {
    throw new Error("This song is too short to hold the hidden message.");
  }
  const maxDraws = Math.max(10_000, count * 64 + sampleCount);
  const drawn = new Uint32Array(DRAWS_AT_ONCE);
  let filled = 0;
  for (let draws = 0; filled < count && draws < maxDraws; draws++) {
    const at = draws % DRAWS_AT_ONCE;
    if (at === 0) draw(drawn);
    const index = drawn[at]!;
    if (taken.has(index)) continue;
    taken.mark(index);
    onIndex(index, filled);
    filled += 1;
  }
  for (let index = 0; filled < count && index < sampleCount; index++) {
    if (taken.has(index)) continue;
    taken.mark(index);
    onIndex(index, filled);
    filled += 1;
  }
  if (filled < count) {
    throw new Error("Unable to scatter the hidden bits across this song.");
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
export function forEachScatterIndexV2(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  taken: IndexBitmap,
  onIndex: (index: number, position: number) => void,
): void {
  const next = mulberry32(seedToMulberryState(seed));
  const draw = (into: Uint32Array) => {
    for (let i = 0; i < into.length; i++) into[i] = Math.floor(next() * sampleCount);
  };
  scatter(sampleCount, count, taken, draw, onIndex);
}

/** Scatter for formats v1, v3 and v4 (SHA-256 counter DRBG over the full domain seed). */
export function forEachScatterIndexKeystream(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  taken: IndexBitmap,
  onIndex: (index: number, position: number) => void,
): void {
  const drbg = new HashDrbg(seed);
  // Numbers at or above this would make some samples likelier than others.
  const limit = Math.floor(0x1_0000_0000 / sampleCount) * sampleCount;
  const draw = (into: Uint32Array) => {
    for (let i = 0; i < into.length; ) {
      const value = drbg.nextUint32();
      if (value < limit) into[i++] = value % sampleCount;
    }
  };
  try {
    scatter(sampleCount, count, taken, draw, onIndex);
  } finally {
    drbg.wipe();
  }
}

type Scatter = typeof forEachScatterIndexKeystream;

function selectWith(forEach: Scatter, sampleCount: number, count: number, seed: Uint8Array, excluded?: Set<number>): Uint32Array {
  if (count + (excluded?.size ?? 0) > sampleCount) {
    throw new Error("This song is too short to hold the hidden message.");
  }
  const taken = new IndexBitmap(sampleCount);
  taken.markAll(excluded ?? []);
  const out = new Uint32Array(count);
  forEach(sampleCount, count, seed, taken, (index, position) => {
    out[position] = index;
  });
  return out;
}

/** The v2 samples as a list, which takes four bytes for each. To go through a whole song, use `forEachScatterIndexV2`. */
export function selectUniqueIndicesSync(sampleCount: number, count: number, seed: Uint8Array, excluded?: Set<number>): Uint32Array {
  return selectWith(forEachScatterIndexV2, sampleCount, count, seed, excluded);
}

/** The v1, v3 or v4 samples as a list. To go through a whole song, use `forEachScatterIndexKeystream`. */
export function selectUniqueIndicesKeystream(sampleCount: number, count: number, seed: Uint8Array, excluded?: Set<number>): Uint32Array {
  return selectWith(forEachScatterIndexKeystream, sampleCount, count, seed, excluded);
}

export function pseudoRandomPadDrbg(length: number, padSeed: Uint8Array): Uint8Array {
  const drbg = new HashDrbg(padSeed);
  const out = new Uint8Array(Math.max(0, length));
  for (let i = 0; i < out.length; i++) out[i] = drbg.nextUint32() & 0xff;
  drbg.wipe();
  return out;
}
