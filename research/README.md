# Songseal research workspace

This folder is for **local experiments** — steganalysis probes, capacity benchmarks, and waveform diffs — without checking personal music into the repository.

## Experiment notes

| Date | Note |
|------|------|
| 2026-12-22 | [Format v4 measurements](./2026-12-22-v4-measurements.md) — fidelity, message integrity, file conversions, interoperability, speed and memory on 1,188 clips, with raw results and scripts. |
| 2026-12-19 | [Demo round-trip & Gemini audio inspection](./2026-12-19-demo-roundtrip-and-ai-inspection.md) — independent v2 seal on a 12.8 s demo WAV, measured SNR/LSB metrics, and Gemini blind comparison (with explicit steganalysis limits). |

## Guidelines

1. **Do not commit copyrighted or private audio.** Use the in-app **Generate Demo Track**, synthetic WAVs from `src/lib/demo.ts`, or your own royalty-free samples kept outside git.
2. **Keep outputs local.** Write results under `research/.local/` (gitignored) or another path listed in `.gitignore`.
3. **Reproduce from tests first.** `npm test` includes round-trip and adversarial coverage; use research scripts only for exploratory work.

## Suggested workflow

```bash
npm install
npm test

# Example: encode/decode round-trip in Node (see tests/roundtrip.test.ts)
npm test -- tests/roundtrip.test.ts
```

### Steganalysis-style checks (manual)

1. Export two WAVs from the Encrypt tab: original preview and encoded output.
2. In Python or similar, subtract PCM sample LSB planes or compute chi-square on LSB distribution — expect changes only where payload was embedded.
3. Re-encode encoded WAV to MP3 and confirm decrypt fails (integrity / lossy-channel test).

### Benchmarking capacity

`maxMessageBytes(sampleCount)` in `src/lib/stego.ts` defines upper bounds. For a given file, load audio in the UI and watch the capacity meter on the Encrypt tab.

## Adding scripts

`research/scripts/run_all.sh WORKDIR` repeats the 2026-12-22 measurements; its header lists what it needs. It downloads test audio into `WORKDIR`, never into the repository.

If you add reusable benchmark scripts, place them in `research/scripts/` and document invocations here. Avoid new npm dependencies unless they are dev-only and justified in the PR description.