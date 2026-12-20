## 2026-12-11 — A command meant to read a launch file can no longer overwrite it (#496)

`plutil` is the Mac's tool for reading settings files. Two of its modes write
their answer back over the file they were given unless told to send it
elsewhere. A review lane used one of them to look at a launch file, destroyed
it without noticing, and WaveCenter's reviews stopped for three hours two days
later.

A written rule already says not to do that. This adds a tripwire: before any
agent session runs such a command, it is refused and told the safe way to read
the file. It covers hand-run sessions, Spirality's lanes and every project's
lanes. It reads only the command as typed, so a script that runs `plutil` can
still get past it.
