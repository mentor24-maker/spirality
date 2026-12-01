## 2026-11-30 — Add the pass-timeout command the build runner already calls (#387)

When an automatic build pass runs past its two-hour limit, it is stopped. The
runner then asks for a note on the ticket that pass was working on, saying
what it was doing. If the same ticket stops a second time, it is meant to go
to Dane. The runner has asked for this for weeks, but the command it asks did
not exist, so nothing was written. A ticket that kept timing out just went
back in line, costing the build lane two hours each time. On one day in
October that added up to about ten hours.

The command now exists. The first stop leaves a note naming the step that
was still running, for example "npm run check:render, 7 minutes in". The
second stop brings the ticket to Dane, with that note and a choice of what
to do next. Anything in those notes that looks like a password or key is
replaced with "[hidden]" before it is written. If the record of what was
running is missing, the note says "unknown" rather than guessing.
