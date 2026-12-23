## 2026-12-22 — Report each project's waiting production SQL from Spirality's relay

Until now the red "Production SQL" banner, the morning text and the My Move
list all waited for a report that no project actually sent, so a database file
that never ran on production stayed silent.

Now Spirality's relay does it itself. Every pass, for each project that names a
database folder, it reads that project's production database (read only, using
the reader built in the earlier slices) and writes the "Production SQL" health
report: red while files are waiting (naming them, or giving a count when there
are too many to fit), green only after a read that found nothing missing, and
amber when production could not be read. A project with no database folder
writes nothing. The report promises to renew at the relay's own pace, so if
the relay stops, the page shows Cannot Tell instead of an old colour. If the
report fails to save, the relay log says so; it never prints a success line
over a failure, and no secret value ever reaches a note or log.
