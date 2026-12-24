/** The first 32 bits of the fractional parts of the cube roots of the first 64 primes (FIPS 180-4, section 4.2.2). */
const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const INITIAL = new Int32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

export const COUNTER_SEED_BYTES = 32;

/**
 * SHA-256(seed ‖ uint32_be(counter)), for a 32-byte seed. A full song needs tens of millions of these. WebCrypto
 * answers each one through a promise, which took many minutes, so this computes them directly.
 *
 * Only for choosing which samples to use. Passwords and encryption stay with WebCrypto.
 */
export class Sha256Counter {
  /** The latest digest, as eight big-endian words. */
  readonly words = new Uint32Array(8);
  private readonly schedule = new Int32Array(64);

  constructor(seed: Uint8Array) {
    if (seed.length !== COUNTER_SEED_BYTES) throw new Error("The scatter seed must be 32 bytes.");
    const view = new DataView(seed.buffer, seed.byteOffset, seed.byteLength);
    for (let i = 0; i < 8; i++) this.schedule[i] = view.getInt32(i * 4, false);
    // The message is always 36 bytes, so its padding is always the same and it fits one block.
    this.schedule[9] = 0x8000_0000;
    this.schedule[15] = 36 * 8;
  }

  digest(counter: number): void {
    const w = this.schedule;
    w[8] = counter;
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15]!;
      const y = w[i - 2]!;
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = w[i - 16]! + s0 + w[i - 7]! + s1;
    }
    let a = INITIAL[0]!;
    let b = INITIAL[1]!;
    let c = INITIAL[2]!;
    let d = INITIAL[3]!;
    let e = INITIAL[4]!;
    let f = INITIAL[5]!;
    let g = INITIAL[6]!;
    let h = INITIAL[7]!;
    for (let i = 0; i < 64; i++) {
      const e1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + e1 + (g ^ (e & (f ^ g))) + K[i]! + w[i]!) | 0;
      const a0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (a0 + ((a & b) | (c & (a | b)))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    const out = this.words;
    out[0] = a + INITIAL[0]!;
    out[1] = b + INITIAL[1]!;
    out[2] = c + INITIAL[2]!;
    out[3] = d + INITIAL[3]!;
    out[4] = e + INITIAL[4]!;
    out[5] = f + INITIAL[5]!;
    out[6] = g + INITIAL[6]!;
    out[7] = h + INITIAL[7]!;
  }

  /** Forgets the seed. */
  wipe(): void {
    this.schedule.fill(0);
    this.words.fill(0);
  }
}
