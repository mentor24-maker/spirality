## 2026-11-30 — Alert when the nightly backup or its off-Mini copy fails (#380)

Every night at 03:15 the Mini backs up the tracker, which holds every
project's tickets, and copies that backup to GitHub so a dead disk cannot take
it. Both worked, but if either one broke (a signed-out GitHub, a full disk)
the only sign was a line in a log file nobody reads. The off-machine copy
could have stopped for weeks unnoticed.

Now a failed night is said on the bus the same morning: the backup job runs
through a small wrapper that, when the backup or the copy fails, posts an
ALARM (which also sends a text) with the end of the log, the same way a
failed lane pass already does. It says it at most once every six hours and
forgets it after the next good night.

That cannot catch a night the job never ran at all, so the heartbeat, which
already runs every ten minutes to check the lanes and the disk, now also
reads the backup log for the newest good copy. If none has landed for a day
and a half, it posts a warning, and one closing line once a good copy lands.
If it cannot read the log, it says "cannot tell" rather than "fine".

The new launch agent takes effect the next time the installer is run on the
Mini.
