## 2026-12-02 — Run the tracker and its nightly backup as system services that start at boot (#415)

On the night of December 1 the Mini's screen-drawing program hung and macOS
ended Dane's desktop session. The Mini itself kept running, but every job
that lived in that session stopped with it, the tracker included, so the
public tracker address showed an error until he logged back in by Screen
Sharing about an hour later.

The installer now has a second way to run the tracker and its nightly
backup: as system services, which macOS starts when the Mini boots, before
anyone logs in, and which keep running when the desktop session ends. They
still run as Dane's own user, so they use the same database and logs.
Putting a job there needs the administrator password, so a session never
does it: run without `sudo`, the installer changes nothing and prints the
one command for Dane to run. With it, the installer stops the old copy
first (two trackers can't share the same port), starts the new one, and
checks it is running. If the new one doesn't start, it says so and puts
the old copy back. Another command undoes it.

`--status` now says which kind each tracker job is. Because the Mac's own
Doppler sign-in is locked until someone logs in, the tracker now reads its
email and suggestion keys with the lanes' own limited Doppler token, from
the file that already holds it, and so does the backup's failure alarm.

The loop lanes stay where they were: a desktop crash still pauses the loop,
but it no longer takes the site down. Tailscale, which carries the public
address, is the next slice.

**After review (same day).** Review found four ways the switch could still
leave the site down, and this round closes them. Running the install a second
time no longer risks losing the working service: the system copy already
there is saved and put back if the new one fails. "Done" now means the
tracker really answers, not just that macOS took the job: the installer
waits up to a minute for it, and undoes the switch if it never answers. A
stop that takes too long prints the exact command that starts the job again.
And a boot before Wi-Fi is up no longer leaves email and suggestions off for
good: the server starts anyway and asks Doppler again in the background for
about a quarter hour. The installer's last lines now tell Dane to check the
next text from the tracker, since only the real switch can show whether the
Messages app still sends them, and name the undo command.
