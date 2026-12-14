## 2026-12-13 — Clear a sync lock that names no owner, so the relay and lanes pull again (SP-591)

The loops take a shared "sync lock" folder before they pull new code. If the
job that made the folder died before it wrote its process number inside, the
folder had no owner, and the check that clears dead locks skipped it. WaveCenter's
relay and lanes then waited on that empty folder for twelve days and never pulled.

Now the relay and every lane treat a lock folder with no owner as stale and take
it over, logging "cleared a STALE sync lock (no pid recorded)". A folder made in
the last minute is still left alone, since its maker may be about to write its
number. New tests cover both cases for the relay and for a lane.
