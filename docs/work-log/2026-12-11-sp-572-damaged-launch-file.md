## 2026-12-11 — The after-restart check names a damaged launch file (#498)

After the Mini restarts, a check looks for background jobs that did not come
back. On 2026-12-08 it said "all jobs back" while WaveCenter's review lane was
down, because that lane's launch file (the file that tells macOS how to start
it) had been damaged, and the check quietly skipped it.

It now tests each unloaded job's launch file with the Mac's own checker,
`plutil`, without changing the file. A damaged file is named in the alarm, and
if the test itself cannot run the check says "cannot tell". Jobs that only run
on a schedule are still left alone.
