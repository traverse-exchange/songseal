/** O(1) sample-index membership; memory ~1 byte per covered index (dense). */
export class IndexBitmap {
  private readonly marks: Uint8Array;

  constructor(readonly sampleCount: number) {
    this.marks = new Uint8Array(sampleCount);
  }

  mark(index: number): void {
    if (index < 0 || index >= this.sampleCount) return;
    this.marks[index] = 1;
  }

  has(index: number): boolean {
    return index >= 0 && index < this.sampleCount && this.marks[index]! === 1;
  }

  markAll(indices: ArrayLike<number>): void {
    for (let i = 0; i < indices.length; i++) {
      this.mark(indices[i]!);
    }
  }
}