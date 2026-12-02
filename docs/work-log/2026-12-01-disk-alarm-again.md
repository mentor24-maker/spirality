## 2026-12-01 — Alarm again when the Mini's disk keeps filling after the first alarm (#403)

The Mini's disk watch used to send its ALARM once and then stay quiet for six
hours, whatever happened next. This morning that meant one alarm at 4.2 GB
free and then silence while the disk fell to 0.3 GB, a few minutes from
stopping the tracker and every lane.

Now the alarm speaks up again whenever free space has halved since the last
one, however recently that was, so a disk that keeps filling keeps being
heard about. Under 1 GB there is one last alarm, "about to stop", sent at once
and saying plainly that the tracker and the lanes stop within minutes. A disk
that sits steady below the limit still gets at most one alarm every six hours,
so the phone is not flooded.
