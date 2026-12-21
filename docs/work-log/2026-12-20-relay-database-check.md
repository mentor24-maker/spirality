## 2026-12-20 — A merge goes live before its database change has been run (SP-655)

A pull request that needed a database change could merge before anyone ran
the SQL: PP-69 did, and the nightly backup failed. The relay already has a
place for a project's own check before a merge (`preMergeCommand`), but the
check was never told which database files a pull request carried, and its
"not merged" note did not say what to do.

Now the relay reads the pull request's files and hands the check the database
ones (`LOOP_DATABASE_FILES`). If the check fails, the note on the ticket opens
in plain words ("this pull request changes the database ... run the file
below; it merges by itself on a later pass"), shows the run block for each
file, then the check's own output. Once the file is run the check passes and
the merge happens on its own, with no second "merge". If the files cannot be
read, nothing merges. A project with no check still merges, but the "Merged"
note now says nothing confirmed the database change was run, and lists the
files. Pull requests with no database file are exactly as before. Each
project's own check (PressPlay's, StarCaster's) is a separate ticket.
