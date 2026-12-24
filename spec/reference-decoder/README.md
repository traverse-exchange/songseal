# Independent v4 decoder

A decoder for Songseal format v4 in Go, using only the standard library. It was written from [`SPECIFICATION.md`](../../SPECIFICATION.md) to find out whether the specification is enough to build one.

```bash
printf '%s' 'the password' | go run . song.wav
```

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
