# Songseal master development roadmap

**Draft for maintainer review.**

Finish and prove v4 before growing the protocol. Songseal’s goal is a verifiable, offline-first privacy application: no mandatory accounts, company-operated message relay, subscription, or undisclosed collection. Strong claims require evidence; none should imply mathematical immunity, undetectability, or AI resistance.

## How to close a checklist item

Label it **Beta**, **Production**, or **Long term**. Link the issue, exact commit and artifact hash where applicable, platform and OS, test scope and result, and reviewer. Keep candidate results separate from final qualification; mark not applicable only with a reason. A green build or model review is evidence, not owner authorization or independent human approval. Keep superseded evidence. Use [#13](https://github.com/traverse-exchange/songseal/issues/13) as the release evidence register rather than duplicating its live status here.

## Where the beta stands

Written on 24 December 2026. [#13](https://github.com/traverse-exchange/songseal/issues/13) has the live status.

The candidate is `8a18250`. Its automated checks passed ([record](evidence/8a18250.md)), and nothing has been released. What is left, in order:

1. **Test on real devices.** Those exact files on Windows and Ubuntu first, then iPhone, Mac and Android. None has been tested yet.
2. **Build one replacement.** It takes the fixes already waiting (accented song passwords, messages that start with a byte order mark, and a warning for damaged stored songs) and anything the device tests find. It needs new evidence, and the affected device tests again.
3. **Human security review.** No reviewer has been chosen. Every review so far was by Claude. App fixes that come out of it mean another candidate.
4. **Signing.** Set up Azure Artifact Signing for Windows, add the Apple signing secrets, run "Release desktop" with `sign_mac` and `sign_windows`, and "Signed iPhone build", each for the first time, and decide who holds the Android key.
5. **The owner approves or refuses the beta.**

Encrypted backups come after the beta. Their format is not frozen: it needs a human cryptographer and the owner's approval first. v5 comes after backups.

## Beta · finish and prove v4

### 1. Release engineering

- [ ] Review and consolidate the durable #14–#16 changes; retire overlapping drafts and temporary workflows only after their evidence is preserved. Integrate reviewed dependency and lockfile changes directly; do not substitute unreviewed files during builds.

- [x] Resolve full-tree and production audit findings to the release threshold (none reported at [`8a18250`](evidence/8a18250.md); repeat for each candidate). Record reviewed moderate findings, ownership, and disposition.

- [ ] Freeze one reviewed RC commit. Run exact-head CI, rebuild all artifacts, complete the native-device matrix, reconcile #13, and record that the approved release scope applies to these exact artifacts before tagging or distributing.

**Evidence:** the "Release desktop" workflow writes a record and a [release manifest](releases/README.md) for the exact files it builds. "Publish release" uploads only those files, once they are tested, signed and approved. Lasting copies are in [evidence](evidence/README.md).

### 2. Offline isolation

- [ ] Verify cold start, background, idle, shutdown and disconnected operation, with process-attributed DNS, TCP and UDP evidence. Distinguish local IPC from external activity; do not count unresolved destinations as clean. Run each platform separately.

- [ ] Confirm dictionary downloads, telemetry and remote resources are absent or prohibited as designed; test that local app navigation and the intended import and share boundaries hold.

- [ ] Publish the tested scope, exact build and reproducible evidence for the offline report. The runs at `8a18250` observed no traffic from the app on hosted machines, an emulator and a simulator. Long idle, everyday use and real devices have not been observed, so this gate is still open.

### Parallel beta work · signing and iPhone qualification

- [ ] Confirm Apple Developer membership, the App Store Connect app record and distribution signing for `app.songseal.mobile`. Verify the export-compliance determination with the authorized account role. Archive and validate a signed device build on the existing macOS runner; use internal TestFlight for qualification.

- [ ] Repeat the native acceptance matrix against signed final artifacts, including clean install, accessibility, background/lock behavior, offline operation, vault persistence and recovery.

## Production · protocol, identity and local privacy

### 3–5. Protocol security, key management and migration

- [ ] Keep v5 separate from the beta. Specify and independently review the use of vetted authenticated encryption, Argon2id and a random 256-bit secret option; use maintained implementations and applicable [RFC 9106](https://www.rfc-editor.org/rfc/rfc9106.html) test vectors. Check legitimate-device memory and runtime budgets separately from security claims. Maintain v1–v4 decode fixtures and publish v5 known-answer and interoperability vectors. Align details with the existing [cryptographic roadmap](CRYPTO_ROADMAP.md).

- [ ] Verify implementation safeguards: secure randomness and nonce handling, separation of key purposes, authenticated metadata, bounds on parser inputs, safe rejection of invalid formats and versions, and safe platform/library behavior for sensitive operations.

- [ ] Add verified recipient keys and sender authentication using reviewed constructions; include fingerprints or QR verification, clear contact status, key-change warnings, rotation, replay handling, and documented limits of offline revocation and recovery. Protect key import, export and backup. Document consequences of device or key compromise.

- [ ] Define versioned migration and interoperability before any future hybrid or post-quantum integration. Use standardized, reviewed components only; make no forward-secrecy or resilience claim beyond the supported design.

### 6–7. Vault, backup and device privacy

- [ ] Verify encrypted vault records, attachments and sensitive metadata. Verify reliable locking and plain-text removal during sleep, backgrounding and interrupted operations; prevent stale work from restoring secrets. Review memory handling, logs, clipboard, previews, cache, temporary files and OS backup. Document secure-deletion limits.

- [ ] Verify transactional writes and restore behavior under interrupted writes and malformed data. Test protected key storage and optional OS-backed biometric unlock where supported.

- [ ] Validate portable encrypted backup integrity, cross-device and cross-OS recovery, contacts/attachments, version migration, and failure atomicity. Document recovery steps and when recovery is impossible.

## Production · audio, platforms and verification

### 8–9. Audio compatibility and Audio Lab

- [ ] Verify exact authorized recovery from saved WAV files and documented lossless conversions; qualify FLAC, supported sample rates and bit depths, mono/stereo, and player compatibility. Validate headers, supported formats, bounds and capacity; communicate when lossy tools may destroy the payload.

- [ ] Treat Audio Lab as a later workflow for waveform viewing, playback quality, capacity, format and integrity checks, educational demos and exportable reports. Keep audio quality separate from detectability claims. Publish compatibility results and a reference decoder for authorized interoperability.

### 10–11. Native qualification and performance

- [ ] Publish an evidence-backed platform matrix covering Windows x64 and supported ARM64, macOS Apple silicon and Intel, Linux x64 and supported ARM64, Android emulator and physical devices, iPhone and simulator, iPad if supported, and specified offline web browsers. State minimum OS versions and exclusions.

- [ ] Verify clean install, upgrades, uninstall, permissions, file pickers, playback, sharing, suspension, storage/memory pressure, restart and cross-platform interchange.

- [ ] Set measurable startup, encoding, decoding, memory, package-size and battery targets. Exercise representative large WAV/FLAC files. Verify cancellation and progress, keep processing off the UI thread, and automate regressions.

### 12–13. Testing and independent verification

- [ ] Maintain unit, integration, UI, interoperability, property, known-answer and frozen regression tests; cover invalid input rejection with synthetic fixtures, race and fault handling, resource limits, dependencies, accessibility and network isolation. Explain test gaps and skips rather than marking them passed.

- [ ] Publish the threat model and trust boundaries. Obtain independent defensive review covering implementation, storage, platform permissions, mobile, desktop, web and supply-chain controls. Map mobile evidence against [OWASP MASVS](https://mas.owasp.org/MASVS/), track findings, verify remediation independently, and publish an appropriately redacted summary. Set a recurring review cadence once owners are assigned.

## Production · trusted distribution and usability

### 14–15. Supply chain and signed releases

- [ ] Pin reviewed dependencies and action revisions, maintain a committed lockfile, audit and review licenses and runtime dependencies, and use least privilege, protected branches and release environments. Secure signing material, document emergency release procedures, and separate QA from publishing.

- [ ] Sign Windows, notarize macOS, sign Android/iOS and verify Linux artifacts or manifests. Verify checksums, CycloneDX SBOM and provenance from the frozen commit. Publish official download locations, changelogs, reproducible build instructions, update verification, supported versions and patch policy. Preserve offline-first behavior for updates. Use [NIST SSDF](https://csrc.nist.gov/pubs/sp/800/218/final) to guide maintenance practices.

### 16–17. Accessible product and Messenger

- [ ] Qualify onboarding, errors, confirmations, status, identity cues, keyboard and screen-reader support, touch targets, contrast, responsive layouts, themes and localization readiness. Use measured usability sessions and applicable [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/) criteria.

- [ ] Refine conversation organization, search while unlocked, contacts, local drafts, attachment limits, native sharing, import/export, duplicate handling and encrypted backups. Distinguish exported from delivered. Add reviewed multi-recipient and verified-sender features only when their design is ready. Keep messaging account-free.

### 18–19. Documentation and governance

- [ ] Maintain README, illustrated onboarding, platform installation, architecture and format specs, privacy policy, recovery and troubleshooting, build reproduction, compatibility and auditable release evidence. Publish a public roadmap and reference documentation.

- [ ] Preserve MIT and third-party notices, maintain SECURITY.md and a private disclosure channel, add contribution and issue/PR standards, handle advisories, recruit independent review and plan maintainer succession. Fund a bug bounty only when it can be responsibly maintained.

## Long term · sustainable ecosystem

### 20–22. Positioning, sustainability and developer tools

- [ ] Establish the official product identity, distribution site, demos, evidence-supported comparisons, feedback, community and responsible trademark/distribution review. Market verified capabilities without unsupported privacy or security claims.

- [ ] Keep core privacy functionality open source. Evaluate sponsorship, optional professional or organizational support, training and MIT-compatible integrations; fund maintenance and independent review. Never monetize communications or user data or weaken security for free users.

- [ ] Build a CLI and stable SDK with examples, independent implementations and automated cross-implementation checks. Document open format governance, backward-compatible extensions and ongoing protocol maintenance.

## Sequence and success standard

1. Finish the v4 gates and release a controlled beta.

2. Develop a separately reviewed, interoperable v5.

3. Add verified offline identities and mature local key management.

4. Expand lossless audio tooling and the developer ecosystem.

5. Sustain independent verification, reproducible releases, adoption and maintenance.

Call Songseal mature when someone can obtain it from a trusted source, verify it, use it without an account, authenticate recipients, recover supported messages across devices, and inspect the code and evidence behind its claims.
