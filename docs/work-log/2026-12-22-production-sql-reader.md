## 2026-12-22 — Read which Supabase migrations have not run on production

Spirality can now answer, for any project, "which of its database files have
not run on production?" Before, each project had to write its own check, and
none did, so Reel Spinner's new tables merged and nothing ran them.

A project's settings file now names the folder of database files (as before)
and, new, how production keeps its record of what has run plus the *names* of
the two Doppler keys holding the access token and project reference. A new
reader compares the files with production's migration history and says one of
four things: all run, these files are missing (oldest first), cannot tell (and
why), or nothing to check. It never says "all run" when it could not read. A
small command, `scripts/production_sql_check.mjs`, prints the answer by hand.
It only reads and never prints a secret. Holding merges and the scheduled
report come in the next slices.
