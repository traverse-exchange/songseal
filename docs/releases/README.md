# Publishing a release

Songseal publishes only files that were built once, then tested, then approved. "Release desktop" builds, signs and tests them. "Publish release" uploads those same files and builds nothing. Two builds of one commit do not give identical files, so a new build always needs new tests and a new approval.

Nothing has been published yet.

## The manifest

Each candidate has one file, `docs/releases/COMMIT.json`, named after its full commit.

| Part | Holds | Written by |
| --- | --- | --- |
| `build` | Commit, build run, check results, and each file's size, SHA-256, provenance, platform and signature | "Release desktop" |
| `release` | Tag, scope, and the installers to publish | A person |
| `deviceTests` | Every test on a real device: `device`, `system`, `tester`, `testedAtUtc`, `sha256` of the file, `result` (`passed` or `failed`) and `evidence` | The tester |
| `securityReview` | `accepted`, with `reviewer` and `evidence`, or `deferred`, with a `reason` | The owner |
| `residualRisks` | Known problems. These appear in the release notes | A person |
| `approval` | `by`, `approvedAtUtc` and `digest` | The owner |

The digest covers everything except the approval, so any later change cancels the approval.

## Steps

1. Run "Release desktop" on `main`. Tick `sign_mac` to sign the Mac apps. If it finishes before the other workflows, run its "evidence record" job again.
2. Save the `songseal-release-manifest` file from that run as `docs/releases/COMMIT.json`. Don't start that run again: another attempt cancels the approval.
3. Test those exact files on real devices and record each result, including failures. A file with a failed test can't be published. Fix it in a new candidate, or leave that file out.
4. Fill in the other parts. The owner runs `node scripts/release-manifest.mjs digest docs/releases/COMMIT.json`, adds the result as the approval, and merges it into `main`.
5. The owner creates the version tag on the approved commit.
6. Run "Publish release" on `main` with the commit. It checks everything, then waits for the owner to approve the `public-beta` deployment. It checks again, uploads to a draft, compares GitHub's hashes, and only then publishes.

Workflow files are deleted after 90 days. A candidate that is not published by then has to be built, tested and approved again.

## What is refused

- A candidate in [withdrawn.json](withdrawn.json). Add a commit there to stop it, even while a run is waiting.
- Checks that did not pass, or files that differ from the manifest or lack provenance from `main`.
- Windows and Mac installers without a valid signature. Debian packages have none of their own, so their hash and provenance are used.
- An installer without a passed device test, or with a failed one.
- A missing review decision, risk list or approval, or a tag on another commit.
- A run that GitHub does not show the owner approved.

## Settings the owner must make

- Make `traverse-exchange` a required reviewer of the `public-beta` environment. Without that, publishing is refused.
- Turn on immutable releases in the repository settings, so that nobody can replace published files later.
- Decide how to sign on Windows. No Windows signing step exists yet, so Windows files can't be published.

The approval inside the manifest is a record, not proof: anyone who can change `main` could write it. GitHub's approval of the deployment is what shows that the owner agreed, and someone with full access to the owner's GitHub account could still get past all of this.
