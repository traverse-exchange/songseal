# Songseal threat model

Songseal is an offline desktop, phone and web app that hides password-protected messages in the least significant bits of 16-bit PCM WAV audio. This document states what that design does and does not protect against.

## Trust assumptions

- You trust the device, and any browser, you run Songseal in for the duration of use.
- You use a strong, unique password and share it only off-network (in person, pass card, etc.).
- Encoded songs stay in **lossless WAV**. Re-encoding to MP3, AAC, or streaming formats destroys the payload.

## What Songseal protects against

| Threat | Mitigation |
|--------|------------|
| Casual inspection of LSBs for a static “Songseal” marker | **Format v4** (and v3 and v2) embed only a random salt at length-derived positions and password-keyed ciphertext. There is no plaintext `SS01` / magic header in new encodings. |
| Confidentiality of the hidden message without the password | AES-256-GCM after PBKDF2-SHA256 (600,000 iterations) with per-message salt and IV. |
| Integrity of the hidden message payload | GCM authentication tag; wrong password, tampered embedded bits, or truncation fails decryption. |
| Network disclosure of audio, message, or password | No backend; processing is local. |
| Offline password handoff via QR pass card | QR is rendered locally, not uploaded. |

## What Songseal does **not** protect against

| Threat | Why |
|--------|-----|
| Malware, keyloggers, or a compromised OS | Anything on the device can read passwords and decrypted messages while you use the app. |
| Weak or reused passwords | Offline guessing and credential stuffing against stolen files remain your risk. |
| Forensic comparison to an identical original release | If an attacker has the same commercial master, differencing WAVs can reveal that LSBs changed. |
| Authentication of the **musical recording** as a whole | Only embedded ciphertext is authenticated. Editing non-embedded samples (upper PCM bits) is not detected. |
| Lossy re-compression or format conversion | Destroys LSB payload. |
| Long-term secrecy if the password is recorded or leaked | Cryptography cannot fix credential compromise. |
| Memory remanence on the device | See **Honesty caveats** below; vault auto-lock clears references and zeros `Uint8Array` buffers where used. |
| Copied passwords and messages | They stay on the system clipboard after the vault locks, where other apps, clipboard history or clipboard sync can read them. Songseal does not clear it. |
| Specialized steganalysis | See **Honesty caveats** below; formats v2 and later remove trivial magic-byte detection only. |

## Honesty caveats

### Steganography is not provably undetectable

Removing the recognizable static header (format v2 and later) stops **trivial signature detection**—for example, grepping LSBs for a fixed magic string. It does **not** prove or guarantee **statistical undetectability**. An adversary with a matching original file can still diff WAVs and see LSB changes; specialized steganalysis may also flag unnatural LSB patterns. Songseal’s goal is indistinguishability from casual inspection and absence of a public format marker, not resistance to a skilled steganalyst with side information.

### Memory wiping is best-effort in the browser

Calling `buffer.fill(0)` on `Uint8Array` values (vault lock, crypto helpers) is **best-effort hygiene**. It cannot guarantee that every copy of a secret has been erased from the JavaScript engine, browser internals, garbage-collected objects, WASM, WebCrypto handles, or OS memory. Passwords held as JavaScript **strings** are not zeroable at all; locking the vault clears application references but not underlying runtime copies.

## Decrypt behavior (v4 / v3 / v2 / v1)

Without the correct password, decryption fails with the same authentication error whether the WAV contains a v4, v3 or v2 payload or is an ordinary unencoded song (v4 is attempted first, then v3, v2 and legacy v1).

## Legacy formats v1 and v2

v1 encodings include a detectable `SS01` header in the LSB stream. v2 used a 32-bit-folded mulberry32 scatter (weaker index selection). v3 uses a **SHA-256 counter DRBG** (`HashDrbg`: `SHA-256(seed ‖ uint32_be(counter))`) for scatter indices and scatters payload bits across almost all available LSB capacity.

**New encodings use format v4**: same authenticated wire body as v2/v3, but scatter only the actual wire bytes (not the full track capacity), using the same SHA-256 counter DRBG with v4 domain labels (`songseal.salt.v4`, `songseal.payload.v4`). Padding in v3/v2 uses a keyed DRBG stream derived from `songseal.pad.v3` / `songseal.pad.v2` (not authenticated; decoders ignore padding).

### Mobile networking and backups

What is **enforced in repository config/code** (and covered by automated policy tests):

| Layer | Enforcement |
| --- | --- |
| Web bundle CSP | `index.html` meta policy: `connect-src 'none'`, no frames, no remote script/style hosts; `offline-guard.js` removes WebRTC |
| Desktop | Request filter limited to bundled files; browser traffic, including WebRTC, is sent to a proxy that cannot exist; the page gets no device permissions except copying text and keeping its storage; the app only loads its packaged code, with integrity checks on Windows and macOS |
| Capacitor | `server.allowNavigation: []`, `cleartext: false`, `androidScheme: https` |
| Android | No `INTERNET` permission, so the system refuses connections from the app's own process (not from system services or other apps it opens); `network_security_config.xml`: no cleartext, system CAs only; `MainActivity` `BridgeWebViewClient` blocks non-local `http://` / `https://` in `shouldInterceptRequest` and navigation |
| iOS | ATS: no arbitrary loads / no arbitrary web content loads; `OfflineWebViewNavigation` cancels external WKWebView navigations; WebKit content rules block page loads from every `http`, `https`, `ws` and `wss` address, and the addresses where Capacitor serves stored files; WebTransport is stopped by the page policy, not by these rules; the page can make only the native calls listed in `OfflineIsolation.swift`, with files limited to the folder for sharing, because Capacitor's own HTTP client and file downloader ignore the page's rules; WebRTC is removed from the page |
| Web, when the host sends [`docs/web-headers.json`](docs/web-headers.json) | Chromium 152 and later refuse every connection except to the app's own origin, including WebRTC, name lookups, worker scripts and leaving the page |
| Shared policy | `src/lib/mobile-net-policy.ts` (unit-tested URL rules) |

What still requires **physical-device verification** (not asserted by CI):

- That OEM/Android WebView builds honor intercept/navigation hooks under every OS version and WebView provider update.
- That no Capacitor or OS plugin opens unexpected outbound sockets during real use.
- That ATS + WKWebView behavior matches expectations when Apple changes WebKit defaults.

Other mobile notes:

- **Android**: `android:allowBackup="false"`, `fullBackupContent="false"`, and data-extraction rules exclude vault data from cloud/device backup.
- **iOS**: Songseal does not exclude its storage from device backups. An iCloud or computer backup may include the encrypted vault and the unencrypted WAV files in the inbox and outbox. This has not been checked on a device.
- **iOS**: `ITSAppUsesNonExemptEncryption` is `false`. All encryption uses the system web view's Web Crypto, and none is implemented in the app. The account holder must confirm this answer before the first upload and check whether a yearly US self-classification report is due.
- Songseal's code opens no network connections. Browser components can open their own: see the [observations](docs/OFFLINE_QUALIFICATION.md) for two that were found and stopped.

### Where network isolation ends

The isolation above limits what Songseal and its page code can do. These are outside it:

- **iPhone has no switch that denies an app the network.** Android has one, and Songseal uses it. On iPhone the protection is the set of blocks listed above, so a flaw in WebKit or in Apple's frameworks could still get past it.
- **A web page cannot fully lock itself in.** Without the headers, hostile code in the page can still use WebRTC through an empty frame, look up a name, or open another site. In Firefox and Safari it can do so even with them. Use the desktop or phone app when this matters. [Platform support](docs/PLATFORM_SUPPORT.md) sorts each platform and browser into a security tier and says what was tested.
- **The operating system works on its own behalf.** Backups, clipboard sync, crash reports, certificate checks and app store services run in other processes. Blocking the app does not block them.
- **Keyboards see what you type.** Songseal refuses third-party keyboards on iPhone, and turns off Apple's Writing Tools in the app on iOS 18 and later. Apple's own keyboard and dictation follow the settings of the device. Android has no way for an app to refuse a keyboard.
- **Browsers have their own services.** The page asks browsers not to send its text to online spelling or writing services, and marks recovered messages as not for translation. Extensions, history sync and download checks are up to the browser.

## Phase 1 Messenger — local inbox/outbox storage

Messenger (contacts, inbox, outbox, opt-in history) is **local-only**; there is no sync or messaging relay.

### What is encrypted vs not

| Data | At rest on device |
|------|-------------------|
| Contact names, notes, shared passwords | Inside the **vault blob** (AES-256-GCM + master passphrase) in IndexedDB `songseal-vault` |
| Inbox/outbox **metadata** (filename, timestamps, contact link, sealed/opened status) | Same vault blob (`VaultPayload.messenger`) |
| Opt-in **recovered message history** | Same vault blob, only if the user enables history |
| **Inbox/outbox WAV attachments** | IndexedDB `songseal-messenger-blobs` as the **raw carrier audio** (`ArrayBuffer` round-trip) |

**Inbox WAV attachments are not encrypted as a whole file.** The sealed song is stored as an **unencrypted audio blob** so it stays playable and **byte-for-byte identical** to the imported file. Security boundaries are separate:

1. **Hidden message payload** inside the WAV — still AES-256-GCM under the song password (steganography layer); not exposed until the user explicitly decrypts.
2. **Messenger metadata** about the attachment — encrypted in the vault, not written to plaintext `localStorage`.
3. **Carrier WAV bytes** — intentionally unchanged in IndexedDB; anyone with filesystem/backup access to the device can copy or play the sealed song without the vault master passphrase (they still need the **song password** to read the hidden message).

Auto-lock clears decrypted contacts, history, and inbox decrypt UI from memory; it does not delete sealed WAV blobs from IndexedDB.

### Identity and shared passwords (not authentication)

Messenger **does not authenticate senders**. A contact’s shared password only proves that someone knew that secret at decrypt time — **not** who created or sent a sealed WAV. Anyone with the password can forge a plausible sealed song offline. Treat shared passwords like offline symmetric keys, not digital identity.

### Local resource limits (Messenger)

Aligned with hardened `main` audio memory policy (`MAX_MEMORY_BITMAP_BYTES`):

| Limit | Value |
|-------|--------|
| Max single inbox/outbox WAV attachment | 200 MiB (same ceiling as PCM bitmap processing) |
| Max inbox or outbox items | 200 each |
| Max contacts / history entries | 200 / 500 |
| Max combined inbox + outbox attachment bytes | 4 GiB, set-aside songs included (`MAX_MESSENGER_AGGREGATE_ATTACHMENT_BYTES`). A device can run out sooner |
| Max encrypted vault **backup JSON** size | 8 MiB for a change that adds something, 64 MiB for an import (metadata only; WAV blobs stay in separate IndexedDB) |
| Vault inner JSON `schemaVersion` | `2`, or `3` when the vault has set-aside songs; absent/`1` = legacy vault array or early messenger payloads |

Deleting an inbox/outbox entry first saves the vault without the row, with a note that the song was deleted, and then removes its audio. If the app stops in between, the next unlock finishes the deletion.

On unlock, **reconciliation** compares the vault with the stored audio. It removes only audio that the vault records as deleted by the user. Audio the vault does not list, for example after an interrupted import or a restored backup, is kept as a **set-aside song** until the user puts it back or deletes it under Song storage. That means unencrypted carrier audio can stay on the device after an interrupted import. Rows whose audio is missing are kept and marked. A song deleted in an earlier build that failed to remove its audio can appear once as a set-aside song.

**Vault persist:** Plaintext payload is snapshotted before async key derivation; writes to `songseal-vault` IndexedDB are serialized and rejected if the vault lock generation changed (prevents empty vault overwrites during auto-lock).

**Backup import:** Messenger limits and strict `saveMessageHistory === true` are enforced when parsing restored JSON; vault KDF parameters are validated before PBKDF2.

**Vault session:** Messenger async operations (import, decrypt, delete, share) capture the lock generation and abort state changes if the vault locks or a new session starts; inbox decrypt uses the cancellable worker/main decrypt pipeline tied to vault lock.

## Reporting

If you find a security issue in Songseal, follow [SECURITY.md](./SECURITY.md) (GitHub private advisories preferred). Do not open a public issue with exploit details.