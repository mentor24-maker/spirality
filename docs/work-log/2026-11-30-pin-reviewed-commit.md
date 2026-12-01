## 2026-11-30 — Merge only the commit that review passed (#385)

When review passes a pull request, it now writes down exactly which version
of the code it checked: the commit's id, a 40-character fingerprint of the
code. Before Dane's "merge" goes through, the relay checks that the pull
request still holds that version, and tells GitHub to merge that version and
nothing else.

Before this, the relay decided whether something had been added after the
review by comparing dates. A commit's date is whatever the person pushing it
says, so a change could be made to look older than the review and slip
through. A project with no extra step before its merges also merged whatever
the branch held at that moment, even if something landed seconds earlier.

One thing still has to work: after every merge the relay brings each waiting
pull request up to date with main, and that adds a new version on top of the
reviewed one. So the relay accepts versions that differ from the reviewed one
only by those updates, and only when git confirms the update added nothing
beyond main's own changes. Anything else is refused with a note asking for a
fresh review.

Tickets already waiting on Dane were reviewed before this, so their reviews
name no version. Their merges will be refused until review passes them
again. The note says so, and gives the command that records a fresh review.
