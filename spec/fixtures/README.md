# Cross-format regression fixtures

Frozen WAV files exercise decoders against payloads produced by **historical encoder commits**, not the current branch’s compatibility encoders.

| File | Format | Encoder commit (full SHA) |
|------|--------|---------------------------|
| `v1-regression.wav` | v1 | `7e2f7abd154efc1d712de568edab853b36d70acd` (initial Songseal) |
| `v2-regression.wav` | v2 | `7022a72c570b23d66859aaaa1ff166a9e677265b` (pre-v3 / PR #5 merge) |
| `v3-regression.wav` | v3 | `22c431e1bbe3440f1f073daa1a1f142c69e70a2d` (main @ Phase-1) |
| `v4-regression.wav` | v4 | `encoderCommitSha` in `manifest.json` (current default encoder at generation time) |

Regenerate (requires git history and network for `npm ci` in worktrees):

```bash
node scripts/generate-historical-fixtures.mjs
```

The script checks out each commit in a temporary `git worktree`, runs that commit’s encoder via `tsx`, and writes WAVs plus `manifest.json` with `encoderCommitSha` metadata.