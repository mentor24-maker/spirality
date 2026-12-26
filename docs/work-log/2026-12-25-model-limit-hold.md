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

After review, six gaps were closed. A lane on Claude's default with no readable
model setting now remembers which model the last limit named, so it moves to
the account that still has it, or waits once, instead of retrying the closed
account. Switching the account by hand now clears its model marks too. When a
reset is more than 8 hours away the message gives the real reset and the next
try, and a retry that meets the same limit is not announced again. If a pass
holds two limit messages, a whole-account one wins and a model's own reset time
is read from its own line. With the usage-limit setting off, model marks hold
nothing. And when the account names cannot be read, the lane waits in 15-minute
steps and says so on the bus, rather than sleeping until a reset days away.

### Round 3 fixes

With two Claude accounts, the "waiting" message could name the wrong return date, so it now gives the earliest real reset across all accounts, separately from the next retry. One wait is no longer announced twice after the 8-hour retry, because a pass closed by a model limit no longer clears the "already said" note. A lane that has an account name but a damaged account record now holds in 15-minute steps and says why, rather than sleeping to the reset. The line for a lane with no account name now says plainly that its sleep does not read the Settings page.
