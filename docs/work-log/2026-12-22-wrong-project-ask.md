## 2026-12-22 — Ask Dane once when a build pass finds a ticket in the wrong project

Reel Spinner's builder claimed two tickets (RS-39 and RS-40) that asked for
tracker pages, which live in Spirality. It skipped them on every pass for
three days, about 250,000 tokens each time, and wrote its reason only in a log
nobody reads.

The build lane's instructions now say what to do instead. The first pass that
finds its ticket belongs to another project posts Dane one card: "Move it to
that project" or "Keep it here". It does not build the ticket, and it hands
the ticket to Dane so it does not sit in Building. After he answers, a later
pass either runs the move (and notes the new ticket number) or builds it as
written. If the move is refused, it leaves one plain note for a hand-run
session and never asks him again. No lane takes a ticket back out of Needs
your input.

Only the lane's instruction file changed; no code. A sample card written to
the rule passes the door's own card check.
