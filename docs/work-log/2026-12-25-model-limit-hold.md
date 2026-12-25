## 2026-12-25 — Running out of one Claude model pauses every lane as if the whole account were out: hold back only the lanes that use that model

On Christmas Day the Fable limit stopped every lane in two projects, even though
the lanes running on Sonnet still had plenty of room. The runner read "You've
hit your Fable limit" the same as "you've hit your weekly limit" and shut the
whole account.

Now the runner tells them apart. A limit that names one model is remembered
against that model on that account only. The account stays open, no project-wide
pause is written, and the lanes on other models keep working. A lane whose model
is out first tries another stored account that still has it. If none does, only
that lane waits: it starts no Claude, writes a line saying which model and when
it comes back, and checks again within 15 minutes. It never switches model on
its own; picking another model on the Settings page, or changing Claude's
default, frees it at the next check. It also says so once on the bus, never as an
alarm. Whole-account limits (weekly, session, 5-hour) behave exactly as before,
and a runner that was already running keeps getting answers it understands.
