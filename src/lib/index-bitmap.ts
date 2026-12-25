/** Remembers which samples are taken, in one bit each. Every index must be below `sampleCount`. */
export class IndexBitmap {
  private readonly marks: Uint8Array;

  constructor(sampleCount: number) {
    this.marks = new Uint8Array(Math.ceil(sampleCount / 8));
  }

  mark(index: number): void {
    this.marks[index >>> 3]! |= 1 << (index & 7);
  }

  has(index: number): boolean {
    return ((this.marks[index >>> 3]! >> (index & 7)) & 1) === 1;
  }

  markAll(indices: Iterable<number>): void {
    for (const index of indices) this.mark(index);
  }
}
