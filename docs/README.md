# Songseal documentation

| Document | Description |
| --- | --- |
| [SECURITY.md](../SECURITY.md) | Supported versions, vulnerability reporting, release verification, offline checklist |
| [THREAT_MODEL.md](../THREAT_MODEL.md) | What Songseal protects against and known limitations |
| [PRIVACY.md](../PRIVACY.md) | Privacy policy (draft) |
| [REVIEW_GUIDE.md](./REVIEW_GUIDE.md) | Starting point for an independent security reviewer |
| [RESOURCE_USE.md](./RESOURCE_USE.md) | Memory and time of the heaviest work, targets, and what a hostile file can cost |
| [MERGE_RULES.md](./MERGE_RULES.md) | What must pass before a change reaches `main`, who approves sensitive changes, and the emergency bypass |
| [STORAGE_INVARIANTS.md](./STORAGE_INVARIANTS.md) | What must stay true of the vault, songs and session, and how it is checked |
| [CRYPTO_ROADMAP.md](./CRYPTO_ROADMAP.md) | Planned future cryptography (random keys, Argon2id) — not shipped yet |
| [PHASE1_MESSENGER.md](./PHASE1_MESSENGER.md) | Phase 1 local Messenger layer (draft) |
| [PUBLIC_BETA_PRERELEASE.md](./PUBLIC_BETA_PRERELEASE.md) | Beta tag/release preparation checklist (no tag yet) |
| [PROTOCOL.md](./PROTOCOL.md) | Summary of the crypto and embedding protocol |
| [SPECIFICATION.md](../SPECIFICATION.md) | Normative Songseal Audio Privacy Protocol and algorithms |
| [spec/test-vectors.json](../spec/test-vectors.json) | Golden compatibility test vectors |
| [spec/reference-decoder](../spec/reference-decoder/README.md) | Independent v4 decoder, what it found in the specification, and the v4 conformance cases |

## Related directories

- [`../research/`](../research/) — optional local experiments and benchmarks (not part of the shipped app)
- [`../electron/`](../electron/) — offline desktop shell and network policy
- [`../src/lib/`](../src/lib/) — implementation source
## Completion and qualification

- [Master roadmap](ROADMAP.md)
- [Platform support and device matrix](PLATFORM_SUPPORT.md)
- [Release evidence, by commit](evidence/README.md)
- [Offline runtime qualification](OFFLINE_QUALIFICATION.md)
- [Dependency remediation review](DEPENDENCY_REVIEW.md)

All completion claims require exact-commit evidence. Public beta authorization is separate from a passing CI run.