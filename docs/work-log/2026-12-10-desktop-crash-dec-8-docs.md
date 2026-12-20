## 2026-12-10 — What to do when the Mini's desktop session crashes (SP-566)

On the morning of December 8 the Mini's screen-drawing service hung and macOS
logged Dane out. The Mini kept running and so did the tracker, but every
loop lane on every project stopped, and the public address answered 502
because the fix for that from the week before had been merged but never
installed. Screen Sharing only showed black, so the Mini had to be restarted
over ssh.

This writes all of that down: what a desktop crash stops and what it leaves
running, how to tell it from a restart, the one command that brings the Mini
back, and what to check afterwards. It also records two things the crash
uncovered. WaveCenter's review lane stayed down for three hours because, two
days earlier, Spirality's own review lane had overwritten its launch file
with a command meant only to read it; that is now a doctrine rule (6.27).
And the alarm that should have named the missing lane said "all jobs back";
the watchdogs page now says why. The thread's prompts are logged too.

No code changed.
