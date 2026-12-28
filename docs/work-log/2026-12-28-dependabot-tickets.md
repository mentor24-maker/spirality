## 2026-12-28 — File tickets weekly for package updates Dependabot proposes

Dependabot is GitHub's bot that proposes package updates as pull requests. Those pull requests never reached any ticket queue, so Dane could not see them and no loop reviewed them. Normie had two open on the morning of 28 December that were found only by chance.

Each project's relay now runs a weekly check, the first pass after noon Mountain time on a Monday (or the next pass after a missed one). It lists the project's open Dependabot pull requests and files one ticket for each, straight into "In review" because the code already exists. The ticket has its own readable name, lists the packages with old and new versions, and carries the `dependabot` tag. The check adds the ticket link to the end of the pull request's body and records the pull request on the ticket, so merging works as for any other ticket. Running it again never files a second ticket, and a ticket left half-finished is finished.

When a pull request later merges, its ticket is closed. When it is closed without merging, the ticket goes to Live as "won't do" with a note. A ticket a lane is building is left until the next check. The loop-review skill has a short section for these tickets, and the contract records the one exception to "the pull request title is the ticket name".

If GitHub or the tracker cannot be read, the step says FAILED, does not mark the week done, tries again on the next pass and raises the usual failed-job alarm. It never says "no updates waiting" after a failed read. `npm run dependabot:tickets -- --dry-run` prints what it would do and writes nothing.
