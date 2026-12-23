## 2026-12-23 — Stop the build lane re-claiming hand-run-only tickets every pass

A ticket marked for a hand-run session only (Upwork Blaster's UB-36) was being
picked up by the build lane about 60 times in one night: claimed, checked,
commented on and handed back each time. Now the queue leaves such a ticket out
(`skipped <id>: hand-run session only`) and `claim` refuses it, so nothing is
written to it. The build skill now tells the pass to re-check the ticket's
blockers by reading, to say nothing when nothing changed, and never to post a
second card for a choice Dane already made. Tickets already in Rework are not
skipped, because their pull request exists.

Review follow-ups: the check that decides whether to start a build pass now
counts a skipped hand-run ticket as work, so its blockers are still re-checked
when it is the only ticket waiting. Only the build runner's own pass is refused
the ticket; a hand-run session can still claim it. The matcher now needs the
phrase to end properly, so an ordinary spec line that merely starts with those
words no longer holds a ticket back.
