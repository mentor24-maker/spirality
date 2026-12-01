## 2026-11-30 — Warn on the bus when the Mini's disk runs low (#374)

The Mini's disk was 97% full this morning, and nothing was watching it. A full
disk stops everything at once: the tracker can't save, the lanes can't build,
and the nightly backup can't write. Nobody would have been warned first.

Now the heartbeat checks free space after every relay pass. It prints one
`disk:` line each time, posts a warning on the bus when free space drops below
20 GB, and posts an `ALARM:` (which reaches Dane's phone) below 5 GB. Each one
is posted at most once every six hours, and a closing line is posted once
space is back. Both limits can be changed on the Settings page, in a new Disk
Space group shown on Spirality only, because one machine needs only one
watcher. If the disk can't be read, the line says "cannot tell", never "fine".
