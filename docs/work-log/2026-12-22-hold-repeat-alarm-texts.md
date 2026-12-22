## 2026-12-22 — Text a repeating machine alarm only once until it changes

The alert phone was getting the same machine alarm over and over: "loop-build FAILED" 38 times in a week, disk warnings 27 times. Now the tracker texts a problem once and holds identical repeats for six hours. "Identical" means the same project and the same first line once numbers, times, percentages and ticket ids are blanked out, so "disk 91%" and "disk 92%" count as one problem. After six hours the alarm texts once more as a reminder.

A held alarm still sits on the bus and still counts in the page header; only the text is skipped, and the log says so. An alarm about production SQL waiting to run is never held: it texts every time. The record lives in memory, so a tracker restart may text one repeat.
