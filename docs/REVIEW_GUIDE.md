# Guide for an independent security reviewer

Songseal hides an encrypted message in the least significant bits of a WAV file. It runs offline as a desktop app (Electron), a phone app (Capacitor) and a static web page, all from the same web code. No independent review has been done yet.

Review a specific commit and record it. [Issue #13](https://github.com/traverse-exchange/songseal/issues/13) names the current candidate and its test evidence.

## Claims to test

| Claim | Where to look |
| --- | --- |
| Without the password, a sealed file does not reveal the message | [`crypto.ts`](../src/lib/crypto.ts), [`stego.ts`](../src/lib/stego.ts), [specification](../SPECIFICATION.md) sections 3 and 5.10 |
| Changing the embedded bits makes decryption fail, with no partial text | `stego.ts`, [`adversarial.test.ts`](../tests/adversarial.test.ts) |
| Bad or oversized WAV and backup files are rejected safely | [`wav.ts`](../src/lib/wav.ts), [`vault-kdf.ts`](../src/lib/vault-kdf.ts), [`vault-payload.ts`](../src/lib/vault-payload.ts) |
| Vault contents are unreadable without the master passphrase, and locking stops work in progress | [`vault.ts`](../src/lib/vault.ts), [`vault-lifecycle.ts`](../src/lib/vault-lifecycle.ts), [`vault-session.ts`](../src/lib/vault-session.ts) |
| The app makes no outside network connections | [`net-policy.ts`](../electron/net-policy.ts), [`OfflineGuardPlugin.java`](../android/app/src/main/java/app/songseal/mobile/OfflineGuardPlugin.java), [`OfflineWebViewNavigation.swift`](../ios/App/App/OfflineWebViewNavigation.swift), [offline qualification](OFFLINE_QUALIFICATION.md) |
| Web content cannot reach the operating system beyond saving a file | [`main.ts`](../electron/main.ts), [`preload.ts`](../electron/preload.ts) |
| Released installers match this source | [`release-desktop.yml`](../.github/workflows/release-desktop.yml), [`publish-release.yml`](../.github/workflows/publish-release.yml), [`release-manifest.mjs`](../scripts/release-manifest.mjs), [release verification](../SECURITY.md#verifying-downloaded-releases) |

## Design choices worth challenging

- One PBKDF2-SHA256 run (600,000 iterations) produces 512 bits, split into the AES-256-GCM key and the key that chooses where bits go.
- Bit positions come from a SHA-256 counter generator written for this project ([`prng.ts`](../src/lib/prng.ts)). It does not encrypt anything. Its SHA-256 is also written for this project ([`sha256-counter.ts`](../src/lib/sha256-counter.ts)), because asking WebCrypto for each block took minutes on a full song. Passwords and encryption use WebCrypto.
- Decryption tries formats v4, v3, v2 and then v1, so an attacker can choose which decoder reads a file.
- Songs in the inbox and outbox are stored unencrypted.
- A shared password does not prove who sent a message.
- JavaScript strings holding passwords cannot be reliably erased from memory.

## Known gaps

- Network use has been observed by the operating system only on CI machines, an emulator and a simulator, and only while the automated app test runs. See [offline qualification](OFFLINE_QUALIFICATION.md).
- The desktop app still accepts Node's `--inspect` option, because the packaged-app tests need it. Someone who can start the app with options can already run code as that user.
- Phone builds have only been tested on an emulator and a simulator.
- An iPhone device backup may include Songseal's storage. Android backups are turned off.
- Someone can make a five-minute song that takes about 40 seconds to refuse, or longer on a phone. With the old v1 format they need no password. It uses little memory, runs outside the window's own thread, and stops when the password or file changes. See [memory and time](RESOURCE_USE.md).
- The app does not claim to resist specialist steganalysis. See the [threat model](../THREAT_MODEL.md).

## Reproducing the tests

Use Node 24.21.0.

```bash
npm ci
npm test                    # unit, integration, format and fuzz tests
npm run test:budgets        # memory and time limits for the heaviest work (Linux)
npm run test:mutation       # breaks each security check in turn and expects a test to fail
npm run desktop:dist:linux  # or :mac, :win
node scripts/run-packaged-smoke.mjs
```

The fuzz tests in [`tests/fuzz/`](../tests/fuzz/) use the same inputs every time. For new ones, or more of them:

```bash
FUZZ_SEED=$RANDOM FUZZ_RUNS=30 npx vitest run tests/fuzz
```

A failure prints the smallest input that causes it. The mutation test covers the files listed in [`mutation-test.mjs`](../scripts/mutation-test.mjs), and [`mutation-survivors.json`](../tests/mutation-survivors.json) explains each change that no test needs to notice.

[`spec/test-vectors.json`](../spec/test-vectors.json) and [`spec/fixtures/`](../spec/fixtures/) hold fixed examples for every format version. Report findings privately, as described in [SECURITY.md](../SECURITY.md#reporting-a-vulnerability).
