# Security policy

Songseal is a local-only steganography tool. This policy describes supported releases, how to report vulnerabilities, and how to verify that desktop installers match what GitHub Actions built.

## Supported versions

| Version | Supported | Notes |
| --- | --- | --- |
| Latest desktop release (`release-*` tag) | Yes | macOS, Windows, Linux installers from [Releases](https://github.com/traverse-exchange/songseal/releases) |
| `main` branch (web / dev) | Best-effort | Run from source at your own risk between tagged releases |
| Format v1 encoded WAV | Decrypt only | Legacy encodings; new seals use format v4 |
| Format v2 encoded WAV | Decrypt only | Legacy; new seals use format v4 |
| Format v3 encoded WAV | Decrypt only | Prior default; new seals use format v4 |
| Phase 1 Messenger | Best-effort | Local-only layer; see [docs/PHASE1_MESSENGER.md](./docs/PHASE1_MESSENGER.md) |

We do not provide security support for forked builds, unofficial mirrors, or installers built outside the repository’s **Release desktop** workflow.

## Reporting a vulnerability

**Please do not open public GitHub issues for exploit details.**

1. Use [GitHub private vulnerability reporting](https://github.com/traverse-exchange/songseal/security/advisories/new) for this repository (preferred), or contact repository maintainers through an existing private channel.
2. Include reproduction steps, affected versions, and impact (confidentiality, integrity, availability).
3. Allow reasonable time for a fix before public disclosure. We aim to acknowledge reports within a few business days.

Safe harbor: we will not pursue legal action against researchers who follow this policy and avoid privacy violations or destruction of user data.

## Verifying downloaded releases

`.github/workflows/release-desktop.yml` builds the files, and `.github/workflows/publish-release.yml` publishes those same files ([how](docs/releases/README.md)). Every release ships:

| Artifact | Purpose |
| --- | --- |
| Platform installers | `.dmg`, `.zip`, `.exe`, `.deb` (per OS) |
| `SHA256SUMS.txt` | Checksums of all installer files |
| `songseal-sbom.cdx.json` | CycloneDX SBOM for npm dependencies |
| `release-manifest.json` | The exact files, their checks, device tests, known risks and approval |
| Build provenance attestations | Sigstore/GitHub attestations for installers and `SHA256SUMS.txt` |

### 1. Check SHA-256 checksums

```bash
# Linux / macOS
cd /path/to/downloaded/release
sha256sum --ignore-missing -c SHA256SUMS.txt

# macOS (BSD)
shasum -a 256 --ignore-missing -c SHA256SUMS.txt

# Windows (PowerShell)
Get-Content SHA256SUMS.txt | ForEach-Object {
  $parts = $_ -split '\s+', 2
  if ($parts.Length -eq 2 -and (Test-Path $parts[1])) {
    $hash = (Get-FileHash -Algorithm SHA256 $parts[1]).Hash.ToLower()
    if ($hash -ne $parts[0].ToLower()) { throw "Mismatch: $($parts[1])" }
  }
}
```

### 2. Inspect the SBOM

```bash
# Quick component list (requires jq)
jq '.components[] | {name, version}' songseal-sbom.cdx.json

# Or open in OWASP Dependency-Track, CycloneDX tools, etc.
```

Review third-party packages against your organization’s policy before installing.

### 3. Verify GitHub build provenance

Requires [GitHub CLI](https://cli.github.com/) with `gh` authenticated:

```bash
gh attestation verify SHA256SUMS.txt -R traverse-exchange/songseal

# Verify a specific installer, e.g. macOS ARM64 DMG:
gh attestation verify Songseal-1.0.0-arm64.dmg -R traverse-exchange/songseal
```

Successful verification confirms the file was produced by the trusted **Release desktop** workflow for this repository (subject to GitHub’s attestation model).

### 4. Compare workflow run (optional)

On the [Actions](https://github.com/traverse-exchange/songseal/actions/workflows/release-desktop.yml) tab, open the run whose number is `build.runId` in `release-manifest.json` and confirm:

- **gate** job passed `npm test` and `npm run build`
- **build** matrix completed on macOS, Windows, and Linux
- **supply-chain** job uploaded `SHA256SUMS.txt`, SBOM, and attestations

## Offline verification checklist

Use this when running Songseal with networking disabled (desktop app or air-gapped browser):

- [ ] Install only from a release you verified with `SHA256SUMS.txt` and (optionally) `gh attestation verify`.
- [ ] On first launch, confirm the UI shows local-only processing (no sign-in, no CDN fetches for app logic).
- [ ] **Desktop (Electron):** the shell blocks outbound network requests; encrypt/decrypt without entering network credentials.
- [ ] **Web build:** serve `npm run build` output from localhost; disable Wi‑Fi or use OS firewall rules to block the browser binary during a test session.
- [ ] Encode a demo track, save WAV, decrypt on the same machine — confirms crypto path without external services.
- [ ] Share passwords only offline (pass card, in person); do not email or chat the password with the WAV.

Songseal cannot guarantee absence of network access from the OS or other applications — only that the application design avoids intentional network use for audio, messages, and passwords. See [THREAT_MODEL.md](./THREAT_MODEL.md) for threat boundaries.

## Scope exclusions

The following are generally **out of scope** for core Songseal security claims:

- Weak or leaked passwords chosen by users
- Malware or compromised operating systems on the host
- Lossy re-encoding of encoded WAV files
- Specialized steganalysis with a matching original master (see threat model)

## Messenger security boundaries (Phase 1)

Contacts, inbox, outbox and history:

| Asset | Protection |
| --- | --- |
| Hidden message inside a sealed WAV | Song password + format v4 steganography/crypto (unchanged stack) |
| Vault JSON (contacts, inbox/outbox metadata) | Master-passphrase–encrypted vault blob in IndexedDB |
| Carrier WAV bytes in inbox/outbox | Stored **unencrypted** in IndexedDB for byte-for-byte preservation and playback; treat device storage as within your trust boundary |
| Sender identity | **Not** cryptographically bound — anyone with the shared song password can seal or decrypt offline |
| Message history | Opt-in, default **off**; plaintext history exists only while the vault is unlocked |

Thank you for helping keep Songseal users safe.