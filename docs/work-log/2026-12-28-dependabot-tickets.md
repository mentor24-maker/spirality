## 2026-12-28 — File tickets weekly for package updates Dependabot proposes

Dependabot is GitHub's bot that proposes package updates as pull requests. Those pull requests never reached any ticket queue, so Dane could not see them and no loop reviewed them. Normie had two open on the morning of 28 December that were found only by chance.

Each project's relay now runs a weekly check, the first pass after noon Mountain time on a Monday (or the next pass after a missed one). It lists the project's open Dependabot pull requests and files one ticket for each, straight into "In review" because the code already exists. The ticket has its own readable name, lists the packages with old and new versions, and carries the `dependabot` tag. The check adds the ticket link to the end of the pull request's body and records the pull request on the ticket, so merging works as for any other ticket. Running it again never files a second ticket, and a ticket left half-finished is finished.

When a pull request later merges, its ticket is closed. When it is closed without merging, the ticket goes to Live as "won't do" with a note. A ticket a lane is building is left until the next check. The loop-review skill has a short section for these tickets, and the contract records the one exception to "the pull request title is the ticket name".

If GitHub or the tracker cannot be read, the step says FAILED, does not mark the week done, tries again on the next pass and raises the usual failed-job alarm. It never says "no updates waiting" after a failed read. `npm run dependabot:tickets -- --dry-run` prints what it would do and writes nothing.

**Rework (review's six findings).**
Review sent this back with six problems, all fixed here. A pull request whose
description is at GitHub's size limit can now still get its ticket link: the
end of the description is cut, with a note saying so. The package list is read
from the table at the top of Dependabot's text, so a long description no longer
loses packages, and the ticket says so when Dependabot's title claims more
updates than could be read. A ticket whose pull request merged before it was
ever recorded is recorded first and then closed. Closing a ticket for an
abandoned pull request now writes the note first and retries a missing outcome
the next week. A pull request that is reopened after its ticket was closed gets
a new ticket (one Dane closed himself is left alone). And finished tickets that
need nothing are no longer read every week, so the check stays quick as the
list grows.

Second review round: a ticket Dane closed himself (done, duplicate or test, not
only won't do) is now found and left alone while its pull request is still open,
so no second ticket is filed. A merged ticket with no outcome is read once and
marked done, so later weeks skip it; and when a new pull request needs a
look at old tickets, only those made since it opened are read.

Third review round: a project whose relay still runs an older release (one with
no Dependabot script) now skips the step with one line instead of failing and
raising an alarm every few hours. The review lane ends a ticket whose pull
request already merged or closed at once, instead of re-taking it until Monday.
Only the newest ticket for a pull request decides whether to file again, so a
ticket Dane closed after a reopen is never replaced. And a closed ticket is
marked done only when its pull request really merged (won't do if it closed
unmerged; left alone while still open).
