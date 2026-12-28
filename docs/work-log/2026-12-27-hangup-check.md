## 2026-12-27 — Check Open Tickets for Hangups Every Five Minutes

The tracker now looks at every open ticket every five minutes and works out
whether it is stuck: a pull request that finished while the ticket stayed
behind, a pull request open while the ticket still says Building, Dane's
answer that nothing acted on, a "Waits on" line that can never finish, a ticket
that only a hand-run session may build sitting free for two hours, or a ticket
that has gone quiet. For each stuck ticket it says why, whose move it is and
how many other tickets wait on it, and the Console and the boards carry that
answer. Nothing is drawn yet (the next two tickets do that), and the check
only reads: it never moves or comments on a ticket.

It matters because Dane kept finding stuck tickets by noticing, then asking.
Now the tracker knows first. A pull request it cannot read raises no flag but
is counted in the log, so "could not tell" never looks like "fine".

Review round: a blocker's finish time now comes from the status change that
finished it (a later tag edit no longer restarts the two hours), a comment no
longer restarts the 20 minutes on a finished pull request, one failed GitHub
read no longer forgets when the check first saw it finished, an unreadable
pull request is always counted, and only the relay's own notes are quoted as
"the relay said".

### Review round 3

The hang-up check made six more mistakes on other projects' tickets, now fixed. It now reads the relay's seat on every project (for example "starcaster relay"), follows a ticket that moved to another project instead of calling it missing, gives Dane's answer its full 30 minutes even when the pull request is already closed, leaves a ticket he is holding by hand alone, counts the 30 minutes from his own word rather than a teammate's later comment, and names a hand-run session as the mover for every rule when one holds the ticket.

### Review round 4

Four more stuck-ticket answers were wrong, now fixed. The relay's own notes (such as "main moved") no longer make it the holder, so PIC-60's case names the hand-run session; a ticket a hand-run session built and sent to In Review now says the review loop unless the session spoke after it entered that status. A merge word on a pull request that did merge is now reported as a finished pull request, not as "nothing has acted on it". A ticket held by hand is left alone even when its pull request is closed. A hand-run-only ticket held back because it shares files with work in flight is no longer called free; the tracker reads this from the stored pull request files and the tickets' `Likely files:` lines, so a pull request whose files the tracker never recorded is not seen.
