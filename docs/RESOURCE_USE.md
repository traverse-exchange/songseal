# Memory and time

What Songseal's heaviest work costs, what it may cost, and what a hostile file can make it cost. Measured on 24 December 2026 on a four-core Linux cloud machine. **Nothing here was measured on a phone.**

## Targets

| | Desktop app and Chromium browsers | Phones |
| --- | --- | --- |
| Longest song | 158,760,000 samples, 30 minutes of 44.1 kHz stereo | 26,460,000 samples, 5 minutes |
| Memory of the page's process while sealing or opening the longest song | 2 GB | 600 MB |
| Time to seal or open the longest song | 10 seconds | 10 seconds |
| Time to refuse any five-minute song | 60 seconds | 3 minutes |

The measurements below meet the desktop targets. The phone targets are proposals until they are measured on a real device. An app that uses too much memory on a phone is closed by the system without warning.

Firefox and Safari have not been measured.

## The built app in Chromium

Memory is the most the page's process ever used, less what it held before the step. "Before" is commit `4db0792`.

| Step | Added memory, before | Added memory, now | Time now |
| --- | --- | --- | --- |
| Load a 5-minute WAV | 271 MB | 222 MB | 0.2 s |
| Seal it | 498 MB | 243 MB | 0.8 s |
| Pick the sealed file | 96 MB | 47 MB | 0.1 s |
| Open it | 156 MB | 111 MB | 0.4 s |
| Load a 30-minute WAV | 1,506 MB | 1,203 MB | 0.8 s |
| Seal it | 2,761 MB | 1,247 MB | 2.1 s |
| Pick the sealed file | 600 MB | 299 MB | 0.4 s |
| Open it | 909 MB | 616 MB | 0.9 s |
| Refuse a hostile 5-minute v1 song | not finished | 95 MB | 47 s |

At its highest, while sealing a 30-minute song, the process held 1.7 GB in all.

- **Stopping and starting again:** opening the hostile song 16 times, each stopping the one before, left memory level at 274 to 279 MB.
- **Two at once:** sealing a five-minute song while the hostile one was being checked took 0.9 seconds, and the process peaked at 683 MB.

## Limits checked on every change

`npm run test:budgets` runs each case in a process of its own on Linux and reads the most memory it used from the system, which includes audio buffers. The limits are in [`check-budgets.mjs`](../scripts/check-budgets.mjs). It runs the same library code as the app, but in Node, without the window or the worker. Memory that is set aside but never touched does not count. While opening the longest song, that is most of a 20 MB list of used samples, so the limit there would not notice if the list grew without being touched.

## Hostile songs

A song can claim that its hidden message fills it completely. The message is only proved genuine or false once all of it has been read, so the work cannot be skipped.

| Song claiming to be full | Who can make it | Before | Now |
| --- | --- | --- | --- |
| v1, 5 minutes, in Chromium | anyone | 540 s | 37 s |
| v1, 5 minutes, in Node | anyone | 399 s, 187 MB | 35 s, 26 MB |
| v4, 5 minutes, in Node | someone with the password | stopped at 400 s | 36 s, 23 MB |
| v2, 5 minutes, in Node | someone with the password | 10 s, 687 MB, then failed | 9 s, 27 MB |
| v1, 30 minutes, in Node | anyone | not measured | 377 s, 97 MB |

The window stays usable meanwhile. There is no Cancel button for opening a song, but changing the password or the file stops it.

Nearly all of the time goes on the last few samples: places are drawn at random, and in an almost full song nearly every draw hits a place already used. Filling 99% of a song takes about 5 draws per sample, and filling all of it about 17. Refusing messages that fill more than 99% of a song would therefore cut the time to about a quarter. It would also refuse genuine messages of that size, which are over 3 MB of text in a five-minute song, so it is a decision for the owner and has not been made.

## Where the memory goes

Sealing needs the original samples, the sealed samples and the finished WAV at the same time, in the worker and then in the window. The copies that were not needed are gone: a second WAV built only to know its size, separate copies of samples read from an ordinary 16-bit file, and copies made when the worker hands over its results.

What is left to gain is mostly in the window, which keeps the original as samples and as a WAV for playing it.

Importing a compressed song costs more than a WAV of the same length, because the browser decodes to 32-bit samples first. A 25-minute MP3 added 1,714 MB with three replaced imports before it.

## Compressed songs that lie about their length

The browser decodes a whole compressed song at once and cannot be stopped or given a limit. It takes the length from the file's header, which anyone can change. Measured in Chromium on 25 December 2026, before at commit `e2d99d1`:

| File claiming to last 3 seconds | Before | Now |
| --- | --- | --- |
| FLAC of 10 hours, 5.6 MB | 12 GB, then the page crashed | refused in 0.1 s, 29 MB |
| FLAC, MP3, M4A, Ogg and WebM of one hour | refused after 2.5 to 4.4 GB | refused within 0.2 s, 11 to 41 MB |

After the crash, with the vault unlocked, every saved entry and stored song was still there, both when idle and while saving. That was one run of each.

Songseal now counts the pieces of sound in the file before decoding it (`src/lib/audio-length.ts`).

**What is left:** one piece can be built to hold many blocks of sound, and only decoding shows that. An M4A made this way was refused only after 4.4 GB, as before. Opus inside MP4 and rarer kinds are not counted either, and their header is believed. Closing this needs a decoder that can stop partway, such as WebCodecs with a reader for each format.

## Choosing another song, and sharing from a phone

- **Replaced imports:** choosing another song now stops reading the one before. The browser's decoder has to finish what it started, so the next song waits for it and never decodes beside it. For four picks of a 25-minute MP3 in a row, the added memory fell from 3,381 to 1,714 MB, and the first import stopped after 3.3 seconds, not 14.3.
- **Sharing:** a phone hands a song to its own code as text. That now goes in parts of 3 MB. Run in Chromium with a stand-in for the phone's side, a five-minute song added 161 MB, down from 1,394. A 30-minute one crashed the page before and now adds 625 MB. **Not measured on a phone.**
- **Nested headers:** files with boxes, tracks or tags nested tens of thousands deep are read without recursion, and what they claim is not trusted.
