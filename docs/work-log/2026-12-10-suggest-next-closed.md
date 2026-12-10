## 2026-12-10 — Show Suggest Next Tasks the recently closed tickets and drop suggestions that overlap each other (#489)

Suggest Next Tasks used to see only the tickets still open. It could not tell
what had just been finished, or what had been turned down, and so could offer
it again. On December 10 one list offered an audit of every account together
with two single checks the audit itself would make; both checks were later
closed as duplicates.

Each run is now also given the tickets closed in the last 30 days (at most 40:
just the number, the name and how it ended), and has two new rules: leave out
what those already did or turned down, and never offer two suggestions where
one would complete the other.
