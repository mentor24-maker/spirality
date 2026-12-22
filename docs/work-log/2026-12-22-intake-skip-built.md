## 2026-12-22 — Intake writes up tickets for work already done: skip a Requested ticket that already has a "PR opened:" line

Phoebe's builder jobs file a ticket, do the work and open a pull request, then
write a "PR opened:" note on the ticket. The ticket sits in Requested, so the
intake lane would have written a spec and asked Dane to say "go" for work that
was already built. Now the queue read has an `--unbuilt` switch that leaves out
any Requested ticket a loop sign-in has already opened a pull request for, and
says which ones it skipped. The intake lane and its "is there any work?" check
both use it, so a queue holding only built tickets costs no Claude session. A
person quoting a link, or a ticket whose notes cannot be read, is never hidden.
