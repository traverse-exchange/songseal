import { createHash } from "node:crypto";
import { concatBytes } from "./bytes";
import { IndexBitmap } from "./index-bitmap";

export function drbgBlockSync(seed: Uint8Array, counter: number): Uint8Array {
  const counterBytes = new Uint8Array(4);
  new DataView(counterBytes.buffer).setUint32(0, counter, false);
  const input = concatBytes(seed, counterBytes);
  return new Uint8Array(createHash("sha256").update(input).digest());
}

export function selectUniqueIndicesHashDrbgSyncNode(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  excluded?: Set<number> | IndexBitmap,
  reservedSlotCount = excluded instanceof Set ? excluded.size : undefined,
): Uint32Array {
  const reservedBitmap =
    excluded instanceof IndexBitmap
      ? excluded
      : (() => {
          const bitmap = new IndexBitmap(sampleCount);
          if (excluded) {
            for (const index of excluded) bitmap.mark(index);
          }
          return bitmap;
        })();
  const reserved =
    reservedSlotCount ??
    (excluded instanceof Set ? excluded.size : 0);
  if (count + reserved > sampleCount) {
    throw new Error("This song is too short to hold the hidden message.");
  }

  let counter = 0;
  let block = new Uint8Array(0);
  let offset = 256;

  const nextUint32 = (): number => {
    if (offset + 4 > block.length) {
      block = new Uint8Array(drbgBlockSync(seed, counter));
      counter += 1;
      offset = 0;
    }
    const view = new DataView(block.buffer, block.byteOffset + offset, 4);
    offset += 4;
    return view.getUint32(0, false);
  };

  const nextIndex = (maxExclusive: number): number => {
    if (maxExclusive === 1) return 0;
    const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive;
    while (true) {
      const value = nextUint32();
      if (value < limit) return value % maxExclusive;
    }
  };

  const out = new Uint32Array(count);
  const chosen = reservedBitmap;
  let filled = 0;
  let draws = 0;
  const maxDraws = Math.max(10_000, count * 64 + sampleCount);

  while (filled < count && draws < maxDraws) {
    draws += 1;
    const index = nextIndex(sampleCount);
    if (chosen.has(index)) continue;
    chosen.mark(index);
    out[filled] = index;
    filled += 1;
  }

  if (filled < count) {
    for (let index = 0; index < sampleCount && filled < count; index++) {
      if (chosen.has(index)) continue;
      chosen.mark(index);
      out[filled] = index;
      filled += 1;
    }
  }

  if (filled < count) {
    throw new Error("Unable to scatter the hidden bits across this song.");
  }
  return out;
}

export function forEachScatterIndexKeystreamSyncNode(
  sampleCount: number,
  count: number,
  seed: Uint8Array,
  reserved: IndexBitmap,
  onIndex: (index: number, position: number) => void,
): void {
  let counter = 0;
  let block = new Uint8Array(0);
  let offset = 256;

  const nextUint32 = (): number => {
    if (offset + 4 > block.length) {
      block = new Uint8Array(drbgBlockSync(seed, counter));
      counter += 1;
      offset = 0;
    }
    const view = new DataView(block.buffer, block.byteOffset + offset, 4);
    offset += 4;
    return view.getUint32(0, false);
  };

  const nextIndex = (maxExclusive: number): number => {
    if (maxExclusive === 1) return 0;
    const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive;
    while (true) {
      const value = nextUint32();
      if (value < limit) return value % maxExclusive;
    }
  };

  let filled = 0;
  let draws = 0;
  const maxDraws = Math.max(10_000, count * 64 + sampleCount);

  while (filled < count && draws < maxDraws) {
    draws += 1;
    const index = nextIndex(sampleCount);
    if (reserved.has(index)) continue;
    reserved.mark(index);
    onIndex(index, filled);
    filled += 1;
  }

  if (filled < count) {
    for (let index = 0; index < sampleCount && filled < count; index++) {
      if (reserved.has(index)) continue;
      reserved.mark(index);
      onIndex(index, filled);
      filled += 1;
    }
  }

  if (filled < count) {
    throw new Error("Unable to scatter the hidden bits across this song.");
  }
}