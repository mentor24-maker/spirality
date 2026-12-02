## 2026-12-01 — Keep the relay's pre-merge step inside the relay's own time limit (#407)

Some projects run a step of their own just before a pull request merges.
WaveCenter's applies changes to its live database. That step was allowed 10
minutes, but the relay, the job that does the merging, stops its whole pass
after about 8 minutes. A slow step could be cut off along with everything
else: nothing was written on the ticket to say why, and every ticket after it
in that pass was skipped, every pass.

Now the relay knows how much of its pass is left. The step gets 10 minutes or
what is left (keeping a minute back to write the note), whichever is shorter.
A step that runs too long is stopped and refused in the usual way, with a note
on the ticket that says how long it had. If less than a minute and a half of
the pass is left, the step waits for the next pass and nothing is written. Run
by hand, the step still gets its full 10 minutes.
