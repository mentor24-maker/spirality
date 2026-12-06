## 2026-12-06 — Let a project's lanes go by a name other than its tracker slug (SP-509)

A project's short name did two jobs: it named the project in the tracker (so every ticket id is built from it, and it can never change) and it named every file the lanes keep in the shared log folder (logs, locks, wake files, the stand-down file). That meant Phoebe could not rename its log files without breaking its tickets.

There is now an optional manifest field, `laneName`. Every log folder file is named for it. Left out, it is the tracker slug, so StarCaster, WaveCenter, Normie and Spirality itself keep exactly the names they have today (a test checks the installer's output is unchanged when the field is written as the default). The installer refuses a project whose lane name is Spirality's own. Nothing moves on the Mini yet: that is the next ticket.
