## 2026-12-06 — Tell Dane on the bus when the Mini has restarted after a crash (#436)

When the Mini crashes and restarts itself, macOS leaves a small report file
about it. Nothing read those files, so Dane found out about the Dec 6 crash by
accident. The loop's heartbeat now looks at that folder on every pass and, for
each crash it has not mentioned yet, posts one alarm on the bus with the time
(Mountain) and the one-line reason the machine gave. It remembers the newest
crash it told, so each is said once, and on its first run it ignores crashes
older than a week so nothing is reported weeks late. If the folder cannot be
read it says "cannot tell" instead of "none", and the relay pass carries on.
