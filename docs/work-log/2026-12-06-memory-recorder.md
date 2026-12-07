## 2026-12-06 — Nothing records the Mini's memory, so a freeze leaves no picture of the minute before: log memory every minute and alarm on the bus when it runs low (#447)

The Mini has frozen and restarted itself three times in ten days, and each time
there was no record of what it was doing just before. This adds a small
recorder that takes a reading of the machine's memory once a minute and writes
it to a file, `~/loop-logs/spirality-memory-readings.txt`. Each reading shows
how tight memory was, how much was swapped to disk, which programs used the
most, and which were stuck waiting on a disk. The file keeps about the last day
and never grows past 20 MB, and each reading is pushed to the disk before the
recorder finishes, so it is still there after a restart. After the next freeze,
`tail -n 400` on that file shows the minutes before it.

The installer sets the recorder up once per machine, next to the tracker. The
warning on the bus when memory runs low is the next ticket (SP-525).
