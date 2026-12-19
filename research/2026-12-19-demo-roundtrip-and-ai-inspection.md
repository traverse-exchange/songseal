# Independent demo round-trip and Gemini audio inspection (2026-12-19)

**Date:** 2026-12-19  
**Repository revision:** `7022a72` on `main` (Songseal **format v2** encoder/decoder at time of test)  
**Purpose:** Document one controlled end-to-end seal/unseal run and a parallel submission of original vs. sealed audio to a general-purpose multimodal model (Gemini), with explicit limits on what the results imply.

---

## Test setup and conditions

| Parameter | Value |
|-----------|--------|
| Cover audio | 12.8 s, 44.1 kHz, stereo, 16-bit linear PCM WAV |
| File size | 2,257,964 bytes (original and sealed) |
| Engine | Songseal repository stego + crypto pipeline (`main` @ `7022a72`, **v2** wire format) |
| Plaintext | `Music carries more than sound. — Songseal demonstration.` |
| Password | `songseal-demo-only-2026` (demo-only; not for production use) |

Artifacts referenced in this note (not committed here): `songseal-original-demo.wav`, `songseal-sealed-demo.wav`.

Encoding and decoding were executed independently against the repository engine (not via subjective listening alone). Timing was measured wall-clock for the embed and extract operations on the demo machine used for the run.

---

## Measured results

| Metric | Original | Sealed | Difference |
|--------|----------|--------|------------|
| File size (bytes) | 2,257,964 | 2,257,964 | **0** |
| Duration (s) | 12.8 | 12.8 | **0** |
| SNR (dB)* | — | — | **79.09** |
| Max sample deviation | — | — | **±1** PCM LSB |

\*SNR is reported **only for this demo track** and this embed; it is not a guarantee for other content, bit depths, or encodings.

| Check | Outcome |
|-------|---------|
| Decrypt with correct password | Success; plaintext matched |
| Decrypt with wrong password | Rejected (authentication failure) |
| Decrypt unencoded original | Rejected |
| PCM modification scope | **LSB-only** (upper 15 bits unchanged per sample) |

**Timing:** encryption **1.62 s**; decryption **1.55 s** (single run on the test environment; not a benchmark suite average).

---

## External AI audio inspection (Gemini)

Both `songseal-original-demo.wav` and `songseal-sealed-demo.wav` were submitted to **Gemini** for audio-oriented inspection (with filenames indicating `original` vs. `sealed`).

| Observation | Report |
|-------------|--------|
| Audible difference | None reported between files |
| Payload discrimination | Could not identify which file carried a hidden payload |
| Message recovery | Could not decode or extract the hidden plaintext (including when filenames hinted at sealing) |

These statements reflect **model-reported behavior on this pair of files**; they are not a certified security evaluation of Songseal against adaptive or forensic adversaries.

---

## Scientific limitations and caveats

1. **Perceptual transparency ≠ undetectability.** This run shows that sealing preserved size, duration, and high SNR on a short demo, and that a general-purpose AI did not audibly or semantically separate the files under the conditions tested. That does **not** establish forensic or statistical undetectability under steganalysis.

2. **LSB footprint on v2 demo.** For this v2 demonstration, approximately **50%** of modified sample values shifted by ±1 LSB (consistent with sparse LSB embedding across the interleaved stream). An adversary with the **original cover WAV** can diff PCM or LSB planes and locate changes. Targeted statistical tests (e.g., LSB histogram bias, chi-square–style tests, RS-style analysis) may flag non-random LSB structure even when listening reveals no difference.

3. **Lossy channels destroy payloads.** Re-encoding to MP3, AAC, or typical streaming transcoding removes or scrambles LSBs; Songseal decryption is expected to fail after such processing. This demo used **lossless WAV** end-to-end.

4. **Format evolution.** Production `main` after audit work may default to **format v3** (keystream-based scatter and stricter resource bounds) while still decrypting v2 files such as the one produced here. This note documents the **v2** experiment at `7022a72` only.

5. **Reproducibility.** To approximate this experiment: generate or use the same demo PCM characteristics, seal with the stated password and message using the v2 encoder at `7022a72` (or `embedMessageV2Legacy` in later trees), verify metrics via WAV parse and sample-wise compare, and run `extractMessage` for pass/fail cases. Keep audio artifacts local per [`research/README.md`](./README.md).

---

## Summary

On a 12.8 s stereo demo WAV at `7022a72` (v2), sealing introduced **no** change in file size or duration, **±1 LSB** sample changes only, **79.09 dB** SNR on that track, and successful authenticated decrypt with the demo password. Gemini did not audibly distinguish original from sealed nor recover the message under the described inspection. Those outcomes support **casual perceptual transparency** and **resistance to this style of general-purpose AI audio inspection**; they do **not** rule out detection by differencing, steganalysis, or a model explicitly trained or prompted for LSB steganography.