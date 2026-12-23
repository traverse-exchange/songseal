# Format v4 measurements (2026-12-22)

**Code measured:** `e059854` on `main`, format v4 encoder, unmodified.
**Raw results:** [`results/2026-12-22/`](./results/2026-12-22/). **To repeat:** [`scripts/run_all.sh`](./scripts/run_all.sh).
**Status:** run twice, by the same Claude session that wrote the scripts. The second run started from an empty folder and gave identical results, apart from timings. Nobody independent has reviewed it.

## Summary

| Question | Result |
|---|---|
| Does the message come back exactly? | Yes, in all 1,050 round trips with random audio and text, including non-Latin text and full capacity. |
| Is damage to the message refused? | Yes, all 616 of 616 single-bit changes to samples that carry it. |
| Is damage to the music noticed? | **No.** Every bit except the lowest can be replaced and the message still opens. |
| How much does the audio change? | Never more than one step out of 65,536 per sample. No listening test was done. |
| Which conversions keep the message? | Lossless ones, but Songseal opens only 16-bit WAV, so other files must be converted back first. |
| Does importing music keep it intact? | 16- and 24-bit WAV yes. **Not FLAC**, which is slightly altered, or resampled if its rate differs from the device's. |
| Do different implementations agree? | Yes: Node on Linux, Windows and macOS, Chromium on Linux, and a second codec written from the specification. |
| Can someone tell that a song is sealed? | Measured, and reported separately. See [Detectability](#detectability). |

## Test audio

1,188 clips, cut from four Ubuntu packages pinned by checksum in [`corpus.json`](./scripts/corpus.json). No audio is stored here.

| Class | Clips | What it is |
|---|---|---|
| `lossless16` | 229 | Instrument, drum and ambient recordings, 16-bit |
| `reduced24` | 143 | 24-bit drum recordings, reduced to 16-bit by Songseal. Only two drum kits |
| `lossydecoded` | 108 | Orchestral game music from Ogg Vorbis, 10 s each |
| `speech8k` | 200 | Telephone-quality speech, 8 kHz |
| `derived8bit` | 200 | The same speech, reduced to 8 bits for this test |
| `derivedsilence` | 79 | Recordings with 1 s of digital silence added for this test |
| `veryshort` | 229 | The first 0.25 s of each `lossless16` clip |

The set has no commercial masters, no classical or vocal albums, and few clips with natural digital silence. Results may differ for those.

## Audio fidelity

Median signal-to-noise ratio in dB, with the lowest and highest clip in brackets. "10%" and "50%" are shares of the clip's capacity. Format v2, which older versions wrote, is shown for comparison.

| Class | v4, 100 bytes | v4, 10% | v4, 50% | v2, 100 bytes |
|---|---|---|---|---|
| `lossless16` | 87 (55 to 114) | 78 (49 to 98) | 71 (42 to 92) | 68 (39 to 89) |
| `reduced24` | 85 (65 to 98) | 72 (47 to 87) | 65 (40 to 80) | 62 (37 to 77) |
| `lossydecoded` | 103 (83 to 114) | 85 (64 to 95) | 78 (57 to 88) | 75 (54 to 85) |
| `speech8k` | 87 (8 to 94) | 83 (6 to 86) | 77 (0 to 79) | 74 (-3 to 76) |

- The largest change to any sample was 1, in all 1,188 clips and all message sizes.
- A short message changes far less in v4 than in v2, because v4 writes only the message and v2 filled the whole song.
- The added noise depends on message size, not on the music: about -122 dBFS for 100 bytes in 10 s of stereo music, and -96 dBFS at 50% of capacity.
- **Quiet passages do worse.** In the quietest 50 ms of some clips the added noise was louder than the recording (down to -18 dB at 50% of capacity), because the recording there was only a step or two high.
- **Digital silence does not stay silent.** All 84 clips that had fully silent 50 ms stretches had some of that silence changed, even by a 100-byte message.

These numbers describe the signal. They do not show that nobody can hear a difference; that needs a controlled listening test, which was not done.

## Payload integrity

| Test | Runs | Opened exactly | Refused | Wrong text |
|---|---|---|---|---|
| Round trip, ASCII | 500 | 500 | 0 | 0 |
| Round trip, accents, Arabic, Chinese, emoji | 500 | 500 | 0 | 0 |
| Message exactly at capacity | 50 | 50 | 0 | 0 |
| Message one byte over capacity | 50 | 0 | 50 | 0 |
| Text containing half a surrogate pair | 1 | 0 | 0 | **1** |
| Flip each message-carrying sample's low bit | 616 | 0 | 616 | 0 |
| Flip an unused sample's low bit | 300 | 300 | 0 | 0 |
| Replace all bits but the lowest with other audio | 20 | **20** | 0 | 0 |
| Remove or add one sample at an end | 3 | 0 | 3 | 0 |
| Wrong password | 1,000 | 0 | 1,000 | 0 |
| Untouched audio | 1,000 | 0 | 1,000 | 0 |

- An opened message proves that the message is intact. It says nothing about whether the music was edited or swapped. The threat model already says this.
- Half a surrogate pair is broken text that a keyboard rarely produces. The encoder replaces it with "�". From reading the code, the app's check after sealing should then refuse to save the file; that path was not run.
- These runs used 1,000 key-stretching rounds instead of 600,000 to save time. Every other test here except the fidelity sealing used 600,000.

## Format compatibility

### Converting a sealed song

Nine sealed clips (three each of music, recordings and speech) were converted with ffmpeg. Every row had the same result for all nine.

| Conversion | Songseal opens the file | After converting back to 16-bit WAV |
|---|---|---|
| WAV copy with title tags | Yes | Yes |
| FLAC, ALAC, WavPack, AIFF (16-bit) | No, asks for the WAV | Yes |
| WAV 24-bit or 32-bit float | No, asks for the 16-bit WAV | Yes |
| Volume changed by 0.1 or 6 dB | No | No |
| Dithered on export | No | No |
| 0.1 s trimmed from the end | No | No |
| Resampled to 48 kHz | No | No |
| 8-bit WAV | No | No |
| MP3 320, AAC 256, Vorbis q10, Opus 256 | No | No |

For FLAC, ALAC, WavPack and AIFF files the app says "Lossy formats strip the hidden message". Those formats are lossless and the message is still there, so that text is wrong for them.

### Importing music to seal

Measured in Chromium 159 on Linux, with an audio device rate of 44.1 kHz. The clip was scaled to near full volume.

| Input | Result |
|---|---|
| WAV 16-bit (44.1 and 96 kHz), WAV 24-bit | Exact |
| WAV 32-bit float | 0.8% of samples off by 1 |
| FLAC 16-bit, 44.1 kHz, stereo and 5.1 | 0.4% of samples off by 1 |
| FLAC at 22.05, 48 or 96 kHz, and Opus | **Resampled to 44.1 kHz without telling the user** |
| MP3, Ogg Vorbis, AAC, mu-law WAV | Imported; these had already lost data |
| AIFF, ALAC, 64-bit float WAV | Refused with a clear error |

- The off-by-one comes from `floatToInt16` in `src/lib/wav.ts`, which multiplies by 32,767, while the browser divides by 32,768. Loud samples round down by one.
- The resampling comes from `decodeWithWebAudio` in `src/lib/audio-decode.ts`, which uses the device's rate. The same FLAC can therefore give a different result on another device. This makes the saved song differ from the source in ways the app's integrity report does not show, because that report compares against the audio after import.

## Interoperability

- [`songseal_ref.py`](./scripts/songseal_ref.py) is a second codec, written from `SPECIFICATION.md` in Python with different crypto libraries. It opens the frozen v1, v2, v3 and v4 files, and its v4 output for the reference input is bit-identical.
- Node 24 and Chromium 159 produced byte-identical sealed files for three fixed inputs (1, 2 and 6 channels). Chromium opened files made by Node and by the Python codec, and the Python codec opened Node's files.
- The [interoperability workflow](../.github/workflows/research-interop.yml) repeated the Node and Python checks on Linux, Windows and macOS. All three produced byte-identical files, and the Python codec opened them ([run](https://github.com/traverse-exchange/songseal/actions/runs/51116077781)).
- The author of the Python codec had already read the app's source, so it is a second implementation but not a fully independent one.
- **Not tested:** Firefox, Safari, the packaged desktop apps, Android and iPhone.

## Speed and memory

Four-core Intel Xeon at 2.1 GHz, stereo 44.1 kHz. Node 24.21.0 figures are medians of three runs, each in a new process. Chromium figures are single runs.

| Song length | Message | Seal, Node | Open, Node | Wrong password, Node | Peak memory, Node | Seal, Chromium | Open, Chromium |
|---|---|---|---|---|---|---|---|
| 30 s | 100 bytes | 0.25 s | 0.21 s | 0.61 s | 72 MiB | 0.22 s | 0.22 s |
| 180 s | 100 bytes | 0.28 s | 0.21 s | 0.64 s | 125 MiB | 0.24 s | 0.24 s |
| 300 s | 100 bytes | 0.29 s | 0.21 s | 0.66 s | 207 MiB | 0.25 s | 0.23 s |
| 1800 s | 100 bytes | 0.52 s | 0.21 s | 0.63 s | 666 MiB | 0.46 s | 0.25 s |
| 180 s | 10,000 bytes | 0.44 s | 0.33 s | 0.69 s | 167 MiB | 0.39 s | 0.33 s |
| 180 s | 100,000 bytes | 1.00 s | 1.05 s | 0.69 s | 169 MiB | 1.59 s | 1.60 s |
| 180 s | 1,000,000 bytes | 11.70 s | 11.72 s | 0.64 s | 172 MiB | not run | not run |

- Time depends on message size far more than on song length. A short message takes about a quarter of a second, nearly all of it key stretching.
- A wrong password takes about three times as long as a right one, because each older format is tried in turn.
- Peak memory at the 30-minute limit was 666 MiB, for 303 MiB of audio. That covers sealing and opening only. The app also keeps the original, the sealed copy and the WAV file, so it will need more; that was not measured.
- These are server-class figures. Phones, battery use and the packaged apps were not measured.

## Detectability

Detectability was measured, and the owner has decided to hold the results until the next format's design addresses them, because [`SECURITY.md`](../SECURITY.md) asks for time to fix problems before details are public. Until they are published, **do not assume that a sealed song cannot be recognised as sealed**. [`THREAT_MODEL.md`](../THREAT_MODEL.md) makes no claim that it can't be.

The 2026-12-19 note reported that a general-purpose AI model could not tell two files apart. That is not evidence that sealing is undetectable.

## Problems found along the way

1. `scripts/benchmark-stress.mjs` does not run on Node 24: it stops with `ERR_MODULE_NOT_FOUND`. `research/scripts/performance.ts` covers the same measurement.
2. `spec/test-vectors.json` has v2 and v3 vectors but none for v4. A v4 reference file exists in `spec/fixtures/`.
3. FLAC import is not exact, and other sample rates are changed silently (see above).
4. The app calls lossless files lossy when asked to open them (see above).

None of these are fixed here, so that this change stays separate from the v4 release work.
