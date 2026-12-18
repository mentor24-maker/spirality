## 2026-12-17 — A ticket can sit in Building for hours with nothing said: alarm on the bus when a ticket in a working status goes quiet (#548)

A ticket moved to Building by a hand-run session sat for about four and a half
hours with no word on it, while eighteen tickets in another project waited on
it. Nothing said so until Dane happened to ask. The relay now runs a fourth
ticket check, `npm run quiet-ticket`, on every wake. When a ticket in
Building, In review or Rework has had no comment and no status change for more
than two hours, it posts once on the bus naming the ticket, how long it has
been quiet, who holds it and how many tickets wait on it. If other tickets wait
on it, directly or through a chain, the post starts with `ALARM:` and is
texted; otherwise it is a plain post. A hand-run holder is named in the post
(no lane will ever hand it back) but does not by itself make it an alarm. It
says again every six hours, and says
once more when the ticket moves. Each stall is kept as one line in a record
file in the log folder, with an empty `cause` for filling in later, so new
hallmarks can be added as patterns appear. The two-hour line is Building's
number from the pulse; slice 2 moves it to the Settings page.
