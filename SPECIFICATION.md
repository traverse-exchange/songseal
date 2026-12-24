# Songseal Audio Privacy Protocol

**Normative specification for format v4** (current default encodings), **format v3** (read-only compatibility), **format v2** (read-only compatibility), and **legacy format v1** (read-only compatibility).

Independent implementations MUST produce bit-identical LSB embeddings and successful decryption for the golden vectors in [`spec/test-vectors.json`](./spec/test-vectors.json) (v2 and v3) and for the known answer in [`spec/v4-conformance.json`](./spec/v4-conformance.json) (v4). Security limitations are defined in [`THREAT_MODEL.md`](./THREAT_MODEL.md).

---

## 1. Terms and notation

| Term | Meaning |
|------|---------|
| **Sample** | One 16-bit signed PCM value after WAV decode. |
| **Sample index** | Integer `i` in `0 .. sampleCount-1` into the interleaved `Int16Array`. |
| **LSB** | Least significant bit: `sample & 1`. |
| **sampleCount** | `samples.length` (total interleaved samples, not frames). |

All multi-byte integers in Songseal payloads use **little-endian** unless stated otherwise.

**Bit packing (embedding order):** For a byte array `B`, bit `k` of the LSB stream is the bit at position `(7 - (k mod 8))` of byte `floor(k/8)` — i.e. **MSB-first within each byte** (network bit order).

Reference functions: `bytesToBits` / `bitsToBytes` in the reference implementation.

---

## 2. Audio container requirements

### 2.1 Encoding (output)

Songseal emits standard **RIFF WAVE** files:

- Audio format code **1** (linear PCM).
- **16 bits** per sample.
- **Little-endian** sample storage in the `data` chunk.
- Channel count **1–8**; samples are **interleaved** (frame-major): index `frame * channels + channel`.

The reference encoder writes a 44-byte header and raw `Int16` PCM little-endian.

### 2.2 Decoding (input)

Decoders MUST accept 16-bit PCM WAV as above. Other WAV variants may be converted to this form before steganography (outside this spec’s scope).

### 2.3 Duration and indexing

- `sampleCount` MUST equal `frameCount * channels`.
- Duration in seconds: `sampleCount / channels / sampleRate`.

---

## 3. Cryptographic primitives

| Parameter | Value |
|-----------|--------|
| Password encoding | UTF-8 (reference: `TextEncoder`) |
| KDF | **PBKDF2** with **HMAC-SHA-256** |
| PBKDF2 iterations | **600,000** (default; configurable in API but vectors use 600k) |
| Per-message salt | **16 bytes** (128 bits), uniform random (embedded in audio for v2) |
| Derived key material | **512 bits** (64 bytes) from PBKDF2 |
| AES key | First **32 bytes** → **AES-256** |
| Stego key | Next **32 bytes** → opaque `stegoKey` for scatter seeds |
| AEAD | **AES-256-GCM** |
| IV / nonce | **12 bytes** (96 bits), uniform random per message |
| GCM tag | **16 bytes** (128 bits), appended to ciphertext by WebCrypto / standard GCM |
| Additional authenticated data (AAD) | **None** (empty) |

### 3.1 Key derivation

```
PRK = PBKDF2-HMAC-SHA256(password_utf8, salt, iterations=600000, dkLen=64)
aesKey = PRK[0..31]
stegoKey = PRK[32..63]
```

Encoders use the password's UTF-8 bytes exactly as entered, without Unicode normalization. Because devices may enter "é" as one character or two, a decoder MAY, after an authentication failure, also try the NFC and NFD forms of the password.

Implementations using WebCrypto import `aesKey` as a raw AES-GCM key.

---

## 4. Format versioning

| Format | ID | Status |
|--------|-----|--------|
| **v4** | Inner plaintext byte `0x04` | **Default for all new encodings** |
| **v3** | Inner plaintext byte `0x03` | Decrypt-only compatibility |
| **v2** | Inner plaintext byte `0x02` | Decrypt-only compatibility |
| **v1 (legacy)** | Header magic `SS01`, version byte `0x01` | Decrypt-only compatibility |

**Decrypt order:** Attempt **v4**, then **v3**, then **v2**, then **v1** (v1 only after a v1 magic peek). Authentication failure on one format tries the next. Plain `INVALID` from inner metadata (wrong format version byte) is fatal for that decrypt path.

Wrong password on non-Songseal audio: each format’s authentication fails; v1 finds no valid header → same user-visible error as wrong password.

**Resource limits (v3/v4):** Encoders and decoders MUST reject `sampleCount > 158_760_000` (~30 minutes of 44.1 kHz stereo interleaved PCM) with a capacity error before scatter.

---

## 5. Format v2 — data layout

### 5.1 Capacity

```
SALT_BITS = 128   // 16-byte salt embedded in LSBs
payloadBits = sampleCount - SALT_BITS
maxPayloadBytes = floor(payloadBits / 8)
```

Minimum audio: `sampleCount >= SALT_BITS` and `maxPayloadBytes >= V2_EMBED_OVERHEAD_BYTES`.

**Maximum UTF-8 message size** (approx):

```
maxMessageBytes = max(0, maxPayloadBytes - V2_EMBED_OVERHEAD_BYTES)
```

Constants:

```
V2_WIRE_PREFIX_BYTES = 4
IV_BYTES = 12
GCM_TAG_BYTES = 16
V2_INNER_META_BYTES = 6
V2_EMBED_OVERHEAD_BYTES = 4 + 12 + 6 + 16 = 38
```

### 5.2 Inner plaintext (AES-GCM input)

Plaintext bytes **before encryption**:

| Offset | Size | Field |
|--------|------|--------|
| 0 | 1 | `formatVersion = 0x02` |
| 1 | 1 | `lsbDepth = 0x01` |
| 2 | 4 | `messageLength` uint32 LE (UTF-8 byte length) |
| 6 | `messageLength` | Message UTF-8 |

```
ciphertextOnWire = AES-256-GCM-Encrypt(aesKey, iv, innerPlaintext)
// ciphertextOnWire includes 16-byte GCM tag at end
ciphertextLength = len(innerPlaintext) + 16
```

### 5.3 Payload byte buffer (before LSB embedding)

Let `bodyLength = IV_BYTES + ciphertextLength` (ciphertext includes tag).

```
wireLength = 4 + bodyLength
```

Build `payload` array of length **`maxPayloadBytes`**:

| Region | Content |
|--------|---------|
| `[0..3]` | `bodyLength` as **uint32 LE** |
| `[4 .. 4+IV_BYTES-1]` | IV |
| `[4+IV_BYTES .. 4+bodyLength-1]` | AES-GCM ciphertext (incl. tag) |
| `[wireLength .. maxPayloadBytes-1]` | Deterministic padding (§5.5) |

Bytes `[wireLength ..]` are **not** interpreted on decrypt; they hide payload length in the LSB distribution.

### 5.4 LSB placement (two regions)

1. **Salt region:** `SALT_BITS` LSBs at indices `saltPositionsV2(sampleCount)`.
2. **Payload region:** `maxPayloadBytes * 8` LSBs at indices `payloadPositionsV2(...)`, **disjoint** from salt indices.

Embed salt bytes as bits (MSB-first per §1), then payload bytes likewise.

**Write rule:** `sample' = (sample & ~1) | bit`

**Read rule:** `bit = sample & 1`

Upper 15 PCM bits MUST be unchanged by a conforming encoder.

### 5.5 Deterministic padding

```
padSeed = SHA256( UTF8("songseal.pad.v2") || stegoKey )
pad = pseudoRandomPadSync(maxPayloadBytes - wireLength, padSeed)
payload[wireLength ..] = pad
```

`pseudoRandomPadSync` (normative):

- Initialize `state` by folding `padSeed`: for each byte `b`, `state = imul(state ^ b, 0x85eb_ca6b)` (32-bit).
- Let `a = state | 0`.
- For `i` in `0 .. length-1`:
  - `a = (a + 0x6d2b79f5) | 0`
  - `t = imul(a ^ (a >>> 15), 1 | a)`
  - `t = (t + imul(t ^ (t >>> 7), 61 | t)) ^ t`
  - `pad[i] = (t ^ (t >>> 14)) >>> 24` (unsigned byte)

### 5.6 Domain-separated seeds (SHA-256)

```
domainSeed(label, optionalKey) =
  SHA256( UTF8(label) )                     if optionalKey absent
  SHA256( UTF8(label) || optionalKey )      otherwise
```

Labels:

| Purpose | Label | Key material |
|---------|--------|----------------|
| Salt scatter | `songseal.salt.v2` | `sampleCountSeed` |
| Payload scatter | `songseal.payload.v2` | `stegoKey` (32 bytes) |
| Padding | `songseal.pad.v2` | `stegoKey` |

**sampleCountSeed:** 4 bytes, **uint32 LE** of `sampleCount`.

Legacy v1 uses `songseal.header.v1` (no key) and `songseal.payload.v1` (stegoKey).

### 5.7 Sample-index permutation (normative)

Both v2 salt and v2 payload use the order that `forEachScatterIndexV2` visits, which `selectUniqueIndicesSync` returns as a list: `selectUniqueIndicesSync(sampleCount, bitCount, seed, excludedSet)`.

**PRNG state from seed:**

```
state = 0
for each byte b in seed:
  state = imul(state ^ b, 0x9e3779b1)
state = state | 0
```

**mulberry32** uniform float in `[0,1)`:

```
a = state (updated each call)
a = (a + 0x6d2b79f5) | 0
t = imul(a ^ (a >>> 15), 1 | a)
t = (t + imul(t ^ (t >>> 7), 61 | t)) ^ t
return ((t ^ (t >>> 14)) >>> 0) / 0x100000000
```

**Selection algorithm** (given `count` indices needed, optional `excluded` set):

- `reserved = |excluded|`; require `count + reserved <= sampleCount`.
- Loop up to `max(10000, count * 64 + sampleCount)` draws:
  - `index = floor(nextFloat() * sampleCount)`
  - If `index` not in `chosen` and not in `excluded`, append to output.
- If still short, scan `index` from `0` upward, same rules.
- Fail if `count` indices could not be allocated.

**Order:** The order of indices in the output array is the order bits are read/written.

**v2 salt:** `selectUniqueIndicesSync(sampleCount, 128, SHA256("songseal.salt.v2" || sampleCountSeed))`

**v2 payload:** `selectUniqueIndicesSync(sampleCount, maxPayloadBytes * 8, SHA256("songseal.payload.v2" || stegoKey), excluded=saltSlots)`

Note: v2 scatter does not use `HashDrbg`.

### 5.8 Decryption (v2)

1. Recompute `saltSlots`; read 128 bits → `salt` (16 bytes).
2. `deriveMessageKeys(password, salt)` → `aesKey`, `stegoKey`.
3. Recompute `payloadSlots` with `stegoKey` and salt exclusion; read `maxPayloadBytes * 8` bits → `payload`.
4. Parse `bodyLength = uint32 LE payload[0..3]`; verify bounds.
5. `iv = payload[4 .. 4+11]`; `ct = payload[4+12 .. 4+bodyLength-1]`.
6. `AES-256-GCM-Decrypt(aesKey, iv, ct)` → inner plaintext; parse §5.2.

Any authentication failure → reject (wrong password, tampering, or recompression).

---

## 5.9 Format v3 — data layout (read-only compatibility)

v3 uses the **same wire payload, inner plaintext, and capacity rules as format v2** (§5.1–§5.5). The inner plaintext version byte MUST be `0x03`. Domain-separated labels and scatter algorithms differ:

| Purpose | Label | Key material |
|---------|--------|----------------|
| Salt scatter | `songseal.salt.v3` | `sampleCountSeed` |
| Payload scatter | `songseal.payload.v3` | `stegoKey` (32 bytes) |
| Padding | `songseal.pad.v3` | `stegoKey` |

**Sample-index selection (v3):** `selectUniqueIndicesKeystream(sampleCount, bitCount, seed, excludedSet)` — SHA-256 counter DRBG (`HashDrbg`) over the full 256-bit `seed` (no 32-bit mulberry fold):

1. `block = SHA256(seed || counter_BE32)` for `counter = 0, 1, …`.
2. Draw 32-bit big-endian values from each block; reject values `≥ floor(2³² / sampleCount) * sampleCount`; map `value % sampleCount` with rejection on duplicates / excluded indices (same collision handling as legacy v1 / §5.7).
3. Memory while selecting indices: an `IndexBitmap` over `sampleCount` (one bit per sample) plus streaming embed/extract — **no** `Uint32Array` of length `maxPayloadBytes * 8` (which would be `O(sampleCount)` and hundreds of MB on long tracks).

**v3 salt:** `selectUniqueIndicesKeystream(sampleCount, 128, SHA256("songseal.salt.v3" || sampleCountSeed))`

**v3 payload:** `selectUniqueIndicesKeystream(sampleCount, maxPayloadBytes * 8, SHA256("songseal.payload.v3" || stegoKey), excluded=saltSlots)`

**v3 padding:** `pseudoRandomPadDrbg` — SHA-256 counter DRBG over `SHA256("songseal.pad.v3" || stegoKey)` (unauthenticated; decoders ignore padding bytes).

Decryption mirrors §5.8 with v3 labels, `parseWireInnerPlaintext(..., 0x03)`, and `assertSampleCountWithinLimits`.

Encoders MUST NOT write v2 or v1. Decoders MUST support v1, v2, and v3 indefinitely.

---

## 5.10 Format v4 — data layout (current default)

v4 uses the same authenticated wire body and inner plaintext envelope as v2/v3. Inner version byte MUST be `0x04`.

| Purpose | Label | Key material |
|---------|--------|----------------|
| Salt scatter | `songseal.salt.v4` | `sampleCountSeed` |
| Payload scatter | `songseal.payload.v4` | `stegoKey` (32 bytes) |

**Scatter count:** only `wireLength * 8` bits (not full `maxPayloadBytes * 8`). Unused LSB capacity outside the wire is left unchanged. This bounds encode/decode time and working memory on long tracks and mobile.

**Sample-index selection:** same SHA-256 counter DRBG as v3 (`forEachScatterIndexKeystream`). Payload positions exclude the salt positions, as in v3.

**Decryption:** follow §5.8 with the v4 labels, except that `wireLength` is not known at the start:

1. Read the first 32 payload bits as `bodyLength` (uint32 LE).
2. If `bodyLength < 34` (IV, inner metadata and tag) or `4 + bodyLength > maxPayloadBytes`, treat it as an authentication failure.
3. Read the next `bodyLength * 8` bits by continuing the same position sequence. The positions do not depend on how many are requested.

The draw limit and linear scan of §5.7 are safeguards. A sequence that needs more draws than the limit has a probability below 10⁻¹⁵ even when the message fills the song, so a decoder may simply redraw until it finds a free position.

**Limits (reference):** desktop `MAX_SAMPLE_COUNT` = 158_760_000 interleaved PCM samples (~30 min stereo @ 44.1 kHz); mobile `MOBILE_MAX_SAMPLE_COUNT` = 26_460_000 (~5 min stereo @ 44.1 kHz). Exceeding limits → `StegoError` `CAPACITY` with a friendly message.

New encoders MUST use v4.

---

## 6. Legacy format v1 (decrypt compatibility)

New encoders MUST NOT write v1.

### 6.1 Header (42 bytes, embedded as 336 LSBs)

| Offset | Size | Field |
|--------|------|--------|
| 0 | 4 | ASCII `SS01` |
| 4 | 1 | `version = 0x01` |
| 5 | 1 | `lsbDepth = 0x01` |
| 6 | 16 | Salt |
| 22 | 12 | IV |
| 34 | 4 | `ciphertextLength` uint32 LE (encrypted UTF-8 length + 16 tag) |
| 38 | 4 | CRC32 IEEE of bytes `[0..37]` |

Header LSB positions: `selectUniqueIndicesKeystream(sampleCount, 336, SHA256("songseal.header.v1"))` using the SHA-256 counter DRBG (`HashDrbg`) over the full domain seed (reference: `src/lib/prng.ts`).

### 6.2 Payload

AES-GCM encrypts **raw UTF-8 message** (no inner meta). Ciphertext bits placed at positions from `selectUniqueIndicesKeystream(..., SHA256("songseal.payload.v1" || stegoKey))` excluding header indices.

---

## 7. Security boundaries (summary)

Songseal authenticates **only the hidden message payload**, not the surrounding recording. See [`THREAT_MODEL.md`](./THREAT_MODEL.md) for threats, steganalysis limits, and memory hygiene.

---

## 8. Golden test vectors

File: [`spec/test-vectors.json`](./spec/test-vectors.json)

Automated tests in `tests/spec-vectors.test.ts` verify:

- Wire payload and ciphertext hex
- Salt index list
- Encoded WAV SHA-256
- Round-trip plaintext

File: [`spec/v4-conformance.json`](./spec/v4-conformance.json)

Holds a v4 known answer (inner plaintext, wire bytes and sample positions) and small WAV files that must open or must be refused. An [independent decoder](./spec/reference-decoder/README.md) builds it, and `tests/v4-conformance.test.ts` runs the app against it. Fields starting with `app` mark cases where the app does something else. The accented password cases are permitted by §3.1. The others are open questions, not requirements.

Regenerate the v2 and v3 vectors (maintainers only):

```bash
UPDATE_SPEC_VECTORS=1 npm test -- tests/generate-vectors.test.ts
```

---

## 9. Reference implementation

The TypeScript reference in this repository (`src/lib/stego.ts`, `src/lib/crypto.ts`, `src/lib/prng.ts`, `src/lib/wav.ts`) is authoritative where this document and vectors agree. If they diverge, **vectors win** and the implementation should be fixed.