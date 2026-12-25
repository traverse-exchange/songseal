# Independent v4 decoder

A decoder for Songseal format v4 in Go, using only the standard library. It was written from [`SPECIFICATION.md`](../../SPECIFICATION.md) to find out whether the specification is enough to build one.

```bash
printf '%s' 'the password' | go run . song.wav
```

It opens v4 only. The [Python codec](../../research/scripts/songseal_ref.py) also covers v1 to v3 and can seal.

## How independent it is

- **Written by Claude (Opus 5.6), not by an independent person.** It does not replace a review or an implementation by a human. Claude also wrote parts of the app and the Python codec, so all three may share the same blind spots.
- **Written without reading the implementation.** Before writing it, this session had read the specification, `docs/PROTOCOL.md`, the fixture and vector files, the interoperability and speed sections of the measurements report, and the Python codec's docstring and function names. It had not opened any app source or the body of the Python codec. Commit [`a7424fb`](https://github.com/traverse-exchange/songseal/commit/a7424fb) holds the decoder and the list below as they were at that point.
- **More independent than the Python codec,** whose author had already read the app's source.
- **The test cases have the same author.** What must happen to each file was written by hand from the specification. The known answer is this decoder's own output, which the app must reproduce. The fields for known app differences were written after reading the app.

## Results

The decoder opened the app's frozen v4 file on the first run, and it needed no change after being compared with the app.

| Check | Result |
|---|---|
| [`v4-conformance.json`](../v4-conformance.json), run by both on every pull request | Agree, apart from the marked differences below |
| Frozen v1 to v3 files, on every pull request | Opened by the app and the Python codec. This decoder refuses them, as a v4-only decoder should. |
| Sealing the ordinary cases with the app, fixed salt and IV | Byte-identical files |
| 210 random songs sealed by the app, half with three random samples altered (run once, 2026-12-24) | Same result for all 210 |
| The same comparison again with candidate `8a18250`, which rewrote how samples are chosen (run once) | Same result for all 210. It also gave the same result as `4db0792` on every song `4db0792` had sealed. |
| 5-minute stereo song, and a song filled to capacity (run once) | Opened |
| Converted with ffmpeg to FLAC, ALAC, AIFF or 24-bit WAV and back, or retagged (run once) | Opened |
| Converted to 320 kbps MP3 and back, or volume changed (run once) | Refused |

The `conformance` job in [`ci.yml`](../../.github/workflows/ci.yml) runs the first three rows on every pull request. The others were run by hand. `go test .` runs the cases on their own. `go test -run TestConformance -update .` rebuilds the file.

## Points where the specification had to be interpreted

Written before the decoder was compared with the app.

| # | Section | What is missing or unclear | Reading used here |
|---|---|---|---|
| A1 | 5.10 | The v4 table does not say that payload positions skip the salt positions. Sections 5.7 and 5.9 say so for v2 and v3. | They are skipped. |
| A2 | 5.10 | The number of bits to read depends on `wireLength`, which is inside the bits being read. The section does not say how a decoder starts. | Read 4 bytes, then continue the same position sequence for the body. |
| A3 | 5.9, 5.10 | "Same collision handling as legacy v1 / 5.7" could include the draw budget and linear scan of 5.7. The budget depends on the bit count, which a v4 decoder does not know at the start. | No budget or scan. Redraw until a free position is found. |
| A4 | 5.8 | "Verify bounds" gives no bounds and no error. | 34 to `maxPayloadBytes - 4`. Anything else is a failed authentication. |
| A5 | 5.2 | No rule for a `messageLength` that differs from the bytes present. | Refuse. |
| A6 | 5.2 | No rule for an `lsbDepth` other than 1. | Refuse. |
| A7 | 4 | A wrong inner version byte is "fatal for that decrypt path". It is unclear whether the older formats are still tried. | Not applicable to a v4-only decoder. Refuse. |
| A8 | 5.2 | No rule for a message that is not valid UTF-8, or that starts with a byte order mark. | Refuse invalid UTF-8. Return a byte order mark unchanged, as part of the message. |
| A9 | 3 | Password normalization, unpaired surrogates and empty passwords are not mentioned. | Use the UTF-8 bytes as given. |
| A10 | 2.2 | Extra chunks, `WAVE_FORMAT_EXTENSIBLE`, wrong chunk sizes and partial frames are not mentioned. | Skip extra chunks. Refuse the rest. |
| A11 | 4, 5.10 | The sample limit is a MUST at 158,760,000 in one place, and a lower mobile value in another. | Use 158,760,000. |
| A12 | intro, 8 | Implementations MUST match the golden vectors, but `test-vectors.json` has cases for v2 and v3 only. | Used `fixtures/v4-regression.wav` for the first check. |

A1 to A4 and A12 are now settled in the specification, because the app and this decoder agree on them. The rest are open.

## Where the app and this decoder differ

None of these affects a song made and opened by the app, except the byte order mark.

| Difference | App | This decoder | Recommendation |
|---|---|---|---|
| Message starts with a byte order mark (U+FEFF) | Drops the mark when opening. Its check after sealing then fails, so it refuses to seal such a message. | Returns the exact message | Fix the app. Exact recovery is the format's purpose. |
| Wrong inner version or LSB depth | Reports a wrong password, after trying the older formats | Refuses as invalid. Section 4 says the same. | Change section 4 to describe the app. Only someone with the password can make such a file, and one error message is simpler. |
| `messageLength` shorter than the bytes present | Shows the shortened message | Refuses | Specify refusal, and change the app in a later release. |
| Message is not valid UTF-8 | Shows replacement characters | Refuses | Same as above |
| Empty password | Refuses | Accepts | Specify that a password is required. |
| WAV variants: extensible header, open-ended data size, odd trailing byte, data before format, 24-bit | Opens | Refuses | Keep the app as it is. Say in section 2.2 that decoders may accept more. |

## Accented passwords

"é" can be stored as one character or as "e" plus a combining accent. They look the same but give different keys, and both the app and this decoder treat them as different passwords. The case "password in the other Unicode normal form" records this. Sealing on one device and opening on another can therefore fail with the right password.

| Option | Existing songs | Effect |
|---|---|---|
| 1. Leave it and document it | Open as now | The problem remains |
| 2. When opening fails, also try the composed (NFC) and decomposed (NFD) forms | Open as now, and some that fail today would open | No format change. A wrong accented password takes up to three times as long. |
| 3. Seal with NFC, and also do option 2 | Open as now | One clear rule for other decoders, but it changes how new songs are sealed. App versions without option 2 would refuse a new song if the password is typed in the decomposed form. |

Option 2 is recommended. It keeps every existing song readable and leaves v4 unchanged. A future v5 should define NFC from the start. The owner has not decided yet, and nothing has been changed.
