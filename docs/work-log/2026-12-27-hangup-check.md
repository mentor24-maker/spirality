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
