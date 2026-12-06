## 2026-12-06 — Find out why the Mini freezes and write down the plan (SP-511)

The Mini restarted itself three times in ten days. This change adds one page,
`docs/MINI_CRASHES.md`, that reads the two crash reports still on the Mini and
says plainly what they show: the Mini froze for about 90 seconds and the
system restarted it on purpose, but neither report names a USB drive, a disk
or a program as the cause. The one thing both share is that the memory
squeezer was out of room, so the page names memory pressure the likeliest
story, keeps the USB drives as a suspect, and says how sure it is of each.
It lists the protection steps, marking which a session can do and which are
Dane's call, and holds the text of the StarCaster ticket that would make
Colima start cleanly after a crash. Nothing on the Mini was changed.

**Rework (review round 1).** Review noted the page had read only the panic
text and skipped the machine snapshot stored inside each report. The page now
has a section for it: free memory was about 14 MB of 16 GB in both reports,
Colima's 6 GB virtual machine was the biggest process both times, the
watchdog program was waiting normally (not stuck on a disk), and the exFAT
drive's software was loaded both times. The verdict is restated on the whole
report and still comes out as memory pressure, medium confidence.
