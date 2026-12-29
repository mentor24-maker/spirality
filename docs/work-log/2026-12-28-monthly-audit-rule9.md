## 2026-12-28 — Allow a monthly audit of Spirality in engineering rule 9

Rule 9 in `CLAUDE.md` used to bar every review-style bug hunt on Spirality's
own code. Dane agreed to one exception, so the rule now allows one audit a
month. The audit looks only at what changed since the last one, counts inside
the same 25 percent cap (the cap did not change), and Dane chooses which
findings become tickets. A deep audit still runs only when he asks for one,
and speculative hardening and other review-style hunts stay barred. The rule
records the date and this ticket, next to SP-530 and SP-543. No other current
doc repeated the ban, and no code changed.
