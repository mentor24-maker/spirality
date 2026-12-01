## 2026-11-30 — Write a runbook for rebuilding the loop on a new Mac (#383)

If the Mini died tonight, the backups would survive (the database and the
launch agents go to a private GitHub repository every night), but nothing
said how to put the pieces back together, in what order, or which of Dane's
accounts each piece needs. Recovery would have been guesswork under
pressure.

There is now one page, `docs/REBUILD_ON_A_NEW_MAC.md`. It first lists every
account the loop depends on (GitHub, Doppler, the Claude subscription,
Tailscale, Resend for email, the Apple ID in Messages for texts, the outside
check-in, Vercel) and what stops working without each. Then it walks from a
bare Mac to the first working lane pass in thirteen steps, each saying who
does it (Dane for logins and secret values, a session for everything else)
and what a good result looks like. It also calls out a hidden tie: the
tracker's public internet address depends on a StarCaster background job,
so that one job has to come back first, even before StarCaster does.

While checking the facts, one detail in the request turned out wrong: texts
need no key, because they go out through the Messages app on the Mac. That
correction is on the ticket.
