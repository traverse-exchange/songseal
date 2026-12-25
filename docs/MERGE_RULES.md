# Rules for merging into `main`

The rules live in GitHub's settings. The copies in [`.github/rulesets/`](../.github/rulesets/) are the agreed version, and only the owner can put them in place. The "Merge rules" workflow compares the two every day and fails when they differ.

## What is enforced

- Changes reach `main` only through a pull request. Nobody can delete `main` or rewrite its history.
- Every check that runs on a pull request must pass on its latest commit: tests, conformance with the independent decoders, dependency audit, desktop, offline Linux, browsers, mutation tests, Android and iPhone.
- `sensitive-review` must pass. It passes by itself unless the pull request touches a path in [`.github/sensitive-files.json`](../.github/sensitive-files.json): cryptography, the vault, song storage, native code, the build, or the checks themselves. Then it waits for the owner to approve on GitHub. Each new push asks again.
- Release tags (`release-*`) cannot be moved or deleted.
- Nobody can create a tag that starts with `v`. GitHub runs the workflows of the tagged commit, and 46 old commits on `main` publish a release as soon as they get such a tag, with no approval.
- Nobody is on the bypass list, including the owner. Merges made for the owner by a tool use the owner's account, so a bypass for the owner would be a bypass for the tool.

A pull request does not have to be up to date with `main`, because the iPhone check takes up to 25 minutes and every merge would restart it for all the others. Two changes that pass alone can therefore still break `main` together. The checks that run on `main` after each merge show that.

## Why the owner approves this way

GitHub does not let people approve their own pull requests. All pull requests here are opened from the owner's account, so a required approving review would block every merge. An environment with a required reviewer does allow it.

This records that the owner agreed. It is not an independent review. Once a second person can review, add a `CODEOWNERS` file and require a code owner's review and approval of the last push.

## Setting it up

The order matters, because a required check that does not exist blocks every merge.

1. In [Settings, Environments](https://github.com/traverse-exchange/songseal/settings/environments), create `sensitive-change`. Turn on **Required reviewers** and add the owner. Leave **Prevent self-review** off, and turn off **Allow administrators to bypass configured protection rules**. Check that `public-beta`, which guards publishing, has the same three settings.
2. Merge the pull request that adds this page.
3. In [Settings, Rules](https://github.com/traverse-exchange/songseal/settings/rules), choose **New ruleset**, **Import a ruleset**, and import `main.json`. Do the same with `release-tags.json` and `retired-tags.json`. The last one affects no pull request, so it can be imported at any time.
4. Delete the old `Protectmain` ruleset. `main` replaces it.
5. Run the [Merge rules](https://github.com/traverse-exchange/songseal/actions/workflows/merge-rules.yml) workflow. It should pass.

Pull requests opened before step 2 need `main` merged into them once, so that the newer checks run.

## Emergency bypass

Use this only when a needed fix cannot wait and a check is failing for a reason outside this repository. A check that failed by chance can be run again instead.

1. Open an issue titled "Merge rules bypassed". Say why, which pull request, and which checks did not pass.
2. In Settings, Rules, set `main` to **Disabled**. Merge that one pull request. Set it back to **Active** straight away.
3. Run the Merge rules workflow and link the passing run in the issue.
4. Close the issue only when the skipped checks have passed on `main`.

GitHub keeps its own record of each change to a ruleset, under **History** on the ruleset's page. If the rules stay off, the daily workflow fails and GitHub emails the owner.

## Limits

- The owner can always change the settings. These rules stop mistakes and make a bypass visible. They do not protect against someone who controls the owner's account.
- The checks run from the pull request's own workflow files, so a pull request could weaken a check it has to pass. That is why every change under `.github/` and `scripts/` needs the owner's approval.
- The daily workflow cannot see the bypass list. Only the owner can.
