# Publishing a release

Songseal publishes only files that were built once, then tested, then approved. "Release desktop" builds, signs and tests them. "Publish release" uploads those same files and builds nothing. Two builds of one commit do not give identical files, so a new build always needs new tests and a new approval.

Nothing has been published yet.

## The manifest

Each candidate has one file, `docs/releases/COMMIT.json`, named after its full commit.

| Part | Holds | Written by |
| --- | --- | --- |
| `build` | Commit, build run, check results, and each file's size, SHA-256, provenance, platform and signature | "Release desktop" |
| `release` | Tag, scope, and the installers to publish | A person |
| `deviceTests` | Every test on a real device: `device`, `system`, `tester`, `testedAtUtc`, `sha256` of the file, `steps`, `result` (`passed` or `failed`) and `evidence` | The tester |
| `securityReview` | `accepted`, with `reviewer` and `evidence`, or `deferred`, with a `reason` | The owner |
| `residualRisks` | Known problems. These appear in the release notes | A person |
| `approval` | `by`, `approvedAtUtc` and `digest` | The owner |

`steps` lists what the test covered. For each platform, passed tests must cover every step below. Files for one platform share the list, because they hold the same app, but each file needs at least `install`.

| Step | Meaning |
| --- | --- |
| `install` | First start on a device without Songseal |
| `upgrade` | Upgrade from an older version, keeping its vault |
| `vault-recovery` | Restore an encrypted vault backup |
| `low-storage` | Save and import with almost no free space |
| `interruption` | Sleep, close or restart during work |
| `accessibility` | Keyboard, screen reader and text size |
| `songs-between-devices` | Open a song from another device, and the other way round |
| `sharing` | Save or share a sealed song |
| `network-isolation` | Watch for network use, connected and disconnected |

If some steps fail, record them as their own failed test. A failure counts against every file for that platform. If only `install` failed, it counts against that file alone.

The digest covers everything except the approval, so any later change cancels the approval.

## Steps

1. Run "Release desktop" on `main`. Tick `sign_mac` to sign the Mac apps and `sign_windows` to sign the Windows installers. If it finishes before the other workflows, run its "evidence record" job again.
2. Save the `songseal-release-manifest` file from that run as `docs/releases/COMMIT.json`. Don't start that run again: another attempt cancels the approval.
3. Test those exact files on real devices, after signing, and record each result, including failures. Signing changes the hash, so tests of an unsigned file don't count for the signed one. A failed test blocks the release. Fix it in a new candidate, or leave that platform out.
4. Fill in the other parts. The owner runs `node scripts/release-manifest.mjs digest docs/releases/COMMIT.json`, adds the result as the approval, and merges it into `main`.
5. The owner creates a tag such as `release-1.0.0-beta.1` on the approved commit. Never use a `v*` tag: GitHub runs the workflows of the tagged commit, and older commits still build and publish on one without any of these checks.
6. Run "Publish release" on `main` with the commit. It checks everything, then waits for the owner to approve the `public-beta` deployment. It checks again, uploads to a draft, compares GitHub's hashes, and only then publishes. If the published files don't match or can still be replaced, it turns the release back into a draft and fails.

Workflow files are deleted after 90 days. A candidate that is not published by then has to be built, tested and approved again.

## What is refused

- A candidate in [withdrawn.json](withdrawn.json). Add a commit there to stop it, even while a run is waiting.
- Checks that did not pass, or files that differ from the manifest or lack provenance from `main`.
- Windows and Mac installers without a valid signature by the signer in [signers.json](signers.json). It names nobody yet, so all are refused. Debian packages have none of their own, so their hash and provenance are used.
- An installer that nobody installed on a real device, a platform whose tests don't cover every step, or a failed test.
- Checks that ran again later and failed.
- An approval older than a device test, or a tag for another version.
- A missing review decision, risk list or approval, or a tag on another commit.
- A run that GitHub does not show the owner approved.

## Settings the owner must make

- Make `traverse-exchange` a required reviewer of the `public-beta` environment. Without that, publishing is refused.
- Turn on immutable releases in the repository settings, so that nobody can replace published files later. Publishing is undone without it.
- Turn on the rules for `main` from #47 first, because the checks here are only as safe as `main`. Block the creation of `v*` tags for everyone, and moving or deleting `release-*` tags.
- Set up Azure Artifact Signing for Windows, and an environment named `windows-signing` that only `main` may use. It needs the variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `SIGNING_ENDPOINT`, `SIGNING_ACCOUNT`, `SIGNING_PROFILE` and `SIGNING_PUBLISHER` (the certificate's whole subject). No key is stored: Azure trusts that environment.
- Put the same certificate subject in `signers.json` for Windows, and `Apple team ID` with your team's ID for both Macs.

## Limits

- The approval inside the manifest is a record, not proof: anyone who can change `main` could write it. GitHub's approval of the deployment shows which account agreed, not which person. Claude sessions work through the owner's account, so the owner has to approve it personally, and no Claude session may.
- Someone with full access to that account could get past all of this.
- A workflow on any branch can ask for write access and create a release without these checks, so whoever can push a branch could publish that way.
- `SHA256SUMS.txt` lists every installer that was built, including any left out of the release.
- The phone apps are not covered. "Signed iPhone build" and "Build mobile" make files without a manifest.
