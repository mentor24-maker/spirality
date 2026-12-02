## 2026-12-01 — Rotate the tracker's request log and the lane logs (#400)

Since the nightly backup job started trimming logs (#397), a lane's log is
emptied once it grows past 50 MB, and what it held is kept beside it as one
compressed earlier copy. Two things read those logs to tell whether a lane is
alive: the heartbeat, which warns Dane when a lane goes quiet, and the Console
page. Neither knew about the copy, so right after a trim a working lane could
look idle, or a pass in the middle of running could look like it had died,
until the lane wrote its next line.

Now both look in the earlier copy when, and only when, the log itself has no
line for the lane. A damaged copy is reported as "cannot read", never a
crash, and the Console decompresses a copy once rather than every few
seconds. Checked by copying the Mini's real lane logs into that shape: the
Console read every lane exactly as it reads the live logs.
