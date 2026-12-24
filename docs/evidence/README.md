# Release evidence

Copies of the records that the "Release desktop" workflow wrote, kept because GitHub deletes workflow runs, logs and files after 90 days. Links inside a record stop working then. The records are unchanged.

"Passed" covers the automated checks of that one commit. It is not approval to release, and no commit listed here has been released.

| Commit | Record | Status |
| --- | --- | --- |
| `8a18250568360f7bc0c061a6c146f36504f1c60d` | [Markdown](8a18250.md), [JSON](8a18250.json) | Candidate on 24 December 2026. Device tests, human review, signing and approval were open |
| `4db0792ce6035d86ecf37397ffcac8adab756272` | [Markdown](4db0792.md) | **Withdrawn.** It passed, but typing in the passphrase box during unlock can lock the user out of the vault (#34) |
| `fed60661c8653f2d353c0f449a2e6229ca902002` | [Markdown](fed6066.md) | Superseded by `4db0792`. It has the same passphrase bug |

[Issue 13](https://github.com/traverse-exchange/songseal/issues/13) has the current status, the decisions, the known problems and earlier evidence.
