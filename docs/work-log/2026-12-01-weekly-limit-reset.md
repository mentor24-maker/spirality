## 2026-12-01 — Read the weekly usage limit's reset date and pause Spirality's lanes until then (#409)

When Claude's weekly allowance runs out, it says when it comes back with a
date: "resets Nov 22 at 5pm". The loop only understood the daily kind of
message ("resets 2:50am"), so a weekly limit looked unreadable and the lanes
tried again every half hour, all week: 391 wasted tries on 2026-11-15 alone.
Spirality's own lanes did not even have the pause switched on.

Now the loop reads the date, and a lane that meets the weekly limit sleeps
until it lifts (up to a week, never longer; a date that makes no sense still
falls back to the half-hour retry). Spirality's lanes have the pause on. A
wake from the tracker page still ends the sleep early. The other lanes hear
about the limit for up to 8 hours as before, then each makes one try, finds
the same limit and sleeps the rest of the way on its own.

Review caught one more thing before it went out: a lane asleep for days
wrote nothing to its log, and the watchdog that texts Dane when a lane goes
silent would have called every lane dead about four times a day all week.
The sleep now writes a short "still here, waiting on the usage limit" line
every 15 minutes, so the watchdog sees the lane is alive and stays quiet.
