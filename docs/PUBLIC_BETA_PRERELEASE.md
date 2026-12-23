# Public beta prerelease checklist (Phase 1 Messenger)

Use this list before tagging a **public beta** release. **Do not** create a git tag or GitHub Release until product sign-off. Issue #13 tracks the frozen RC and release evidence. Qualification candidates do not authorize distribution.

## Automated gates (CI / local)

- [ ] `npm test` — full Vitest suite (vault persist serialization, Messenger integration, crypto golden vectors)
- [ ] `npm run build` — production web bundle
- [ ] `npm run build:electron` — Electron main/preload compile
- [ ] `npx cap sync` — native projects reflect latest `dist/`
- [ ] `npm audit` and `npm audit --omit=dev` — **0** production dependency vulnerabilities

## Desktop release supply chain (when ready to tag)

Reference workflow: [`.github/workflows/release-desktop.yml`](../.github/workflows/release-desktop.yml)

- [ ] **gate** job: test + build on clean runner
- [ ] **build** matrix: macOS (arm64 + x64), Windows, Linux artifacts
- [ ] **supply-chain** job: `SHA256SUMS.txt`, CycloneDX SBOM (`songseal-sbom.cdx.json`), Sigstore/GitHub attestations
- [ ] **evidence record** job: `songseal-release-evidence` lists every check, earlier failure and file hash for the exact commit. Re-run it if another workflow was still going. It is not an approval to publish
- [ ] Maintainer verification per [SECURITY.md](../SECURITY.md) (`sha256sum -c`, optional `gh attestation verify`)

Local packaging (current OS):

```bash
npm run icons
npm run desktop:dist          # current OS
npm run desktop:dist:linux    # .deb (Linux CI parity)
```

Artifacts land in `release/` (gitignored).

## Mobile release workflows (when ready)

Reference workflow: [`.github/workflows/`](../.github/workflows/) — **Build mobile** for debug APK artifact; store signing is manual.

- [ ] `npm run mobile:sync` after UI/crypto changes
- [ ] Android: release keystore + `bundleRelease` / Play AAB (see [README.md](../README.md))
- [ ] iOS: Xcode Archive + App Store Connect (requires macOS + Apple signing)

## Manual QA (physical devices & signed installers)

- [ ] Install from a **signed** or CI-built installer (not dev `npm run desktop:dev` only)
- [ ] Offline encrypt → save WAV → decrypt round-trip (format **v4** default)
- [ ] Legacy **v3/v2/v1** fixture decrypt on same build
- [ ] Vault: create, unlock, lock on timeout, persist entry across reload
- [ ] Messenger: import inbox WAV (play carrier audio), decrypt hidden message, outbox share path
- [ ] Messenger: confirm message history stays empty until user opts in
- [ ] Lock vault during long save — confirm status text matches storage (unchanged vs committed-then-locked)
- [ ] Desktop Electron: confirm blocked outbound network during session
- [ ] Mobile: Encrypt & Save → system share sheet; sideload debug APK or TestFlight build

## Documentation sign-off

- [ ] [README.md](../README.md) — v4 default, Messenger boundary summary
- [ ] [SECURITY.md](../SECURITY.md) — supported versions, Messenger table, release verification
- [ ] [THREAT_MODEL.md](../THREAT_MODEL.md) — Messenger + format honesty
- [ ] [docs/PHASE1_MESSENGER.md](./PHASE1_MESSENGER.md) — limits, persist behavior, rollback

## Explicitly out of scope until GA

- Publishing a `v*` git tag or GitHub Release
- Promoting a qualification candidate without evidence review
- Changing normative crypto/stego engine files (`crypto.ts`, `stego.ts`, `prng.ts`, `wav.ts`)
## Release authorization

The desktop publishing job runs only for an explicit workflow dispatch on a v-tag with publish_release=true. Protect the public-beta environment with an authorized human reviewer and signing credentials before using it. The environment declaration in YAML does not create reviewer protection. Confirm the approved commit, artifact checksums, test scope, residual risks and signing identity before authorization.