## 2026-12-10 — Keep every Suggest Next Tasks run and mark tickets filed from a suggestion (#492)

Suggest Next Tasks used to remember only its latest answer for each project,
and a ticket filed from one looked like a ticket typed by hand. So nobody
could say whether the suggestions were any good: how many were taken up, or
how those ended.

The tracker now keeps the last 50 runs for each project, and a ticket filed
from a suggestion records which run and which suggestion it came from. Its
page says "Filed from a Suggest Next Tasks run" with the date. Nothing changes
about how the panel works. Reporting figures built on this are the next slice.

On first start after the merge, the tracker moves each project's one saved run
into the new list. This was tried on a copy of the live data first, and all of
it came across.
