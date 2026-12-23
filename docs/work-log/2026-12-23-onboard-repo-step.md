## 2026-12-23 — Make the project's GitHub repository during onboarding

Until now Dane had to make an empty GitHub repository by hand before the onboarding wizard could start. The wizard now has a `repo` step, right after the read-only look, that makes it. It uses the repository name Dane already answered, plus one new answer, whether the repository is private or public. Blank means private, and a setup already under way is not stopped to ask for it.

A repository that already exists is only looked at, never changed. If GitHub refuses to make one, or what it reads back is not what was asked for, the wizard says so, prints the command to rerun and stops. The read-only look now says "will do" for a missing repository, and it still says BLOCKED when the owner is not an account this Mac's GitHub sign-in can make repositories under. Making a repository costs nothing on GitHub. The onboarding checklist describes the new step.

Review round: a visibility typed as `Public` or with a typo is now read without regard to case, and a typo is asked again on the spot instead of falling back to private. A failed read of the account's organisations now says "could not tell" instead of a false BLOCKED.
