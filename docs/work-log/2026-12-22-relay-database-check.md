## 2026-12-22 — Hold a database pull request until its files have run on production

A pull request that changes a project's database can no longer merge until
the change is really on that project's production database. Before it merges,
the relay now asks Spirality's own reader (built in the two slices before this
one) which of the pull request's database files, and which earlier files
already on main, production has not run. If any are missing, nothing merges:
the ticket gets a note with the file to run, and Dane's "merge" word stays
unspent, so the relay merges by itself on a later pass once the file has run.

It fails closed. If Spirality cannot read production, or the project has a
database folder but no reader settings, or the pull request's file list cannot
be read, the merge is held and the note says which. The old behaviour, merging
anyway with a note that nothing checked, is gone. A pull request with no
database file merges exactly as before, and a project's own pre-merge step
still runs afterward.

Why it mattered: on 12/22 a Reel Spinner pull request merged with a migration
nobody had run, and the Productions screen broke. The old hold depended on a
check each project had to write for itself, and none had.

Review fix: the "Merged:" note said Spirality had read the production database even when it had not (a project with no database settings gets an answer of "none"). It now says so only when the reader really answered "ok"; otherwise the honest "nothing confirmed the change was run" lines stay. A test covers the "none" case.
