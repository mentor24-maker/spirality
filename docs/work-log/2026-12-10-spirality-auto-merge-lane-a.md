## 2026-12-10 — Spirality's safe pull requests can merge themselves (SP-536)

Until now every change to Spirality waited for Dane to say "merge", even one
that only touched a test or a document. This turns on the first, narrowest
auto-merge lane for Spirality: once review has passed such a change and its
checks are green, the machine announces it on the ticket, waits an hour, and
merges it unless Dane comments. Code in `scripts/`, `lib/` and `tracker/`
still waits for his word, and so do the rules and instructions the machine
works under.

It also makes the lane's trouble reach his phone. StarCaster's lane once sat
switched off for 19 days because it only said so in the Team chat. Now the
switch-off notice, its daily reminder and a daily summary that reports a merge
are texted.
