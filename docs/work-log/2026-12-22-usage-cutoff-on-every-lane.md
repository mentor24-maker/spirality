## 2026-12-22 — Confirm every lane on the Mini runs the usage cutoff

The usage cutoff (a lane sleeps instead of starting a pass when Claude usage is
near its limit) had shipped, but no lane log showed it running. Two reasons:
release-4, which most projects ran, was cut before the cutoff, and every lane
runner on the Mini had been started on 12/18, and a running bash script never
reloads itself.

What was done: Alphire UX, Cassidy, Normie, PressPlay, StarCaster and Upwork
Blaster were named onto release-5 (which includes the cutoff; Reel Spinner
already ran it). Then each project's lane runners were restarted one at a time,
only while sleeping between passes. Normie, PressPlay and StarCaster then
logged "usage check: ... under the 95% cutoff" under a new START line.

What is still true: Alphire UX, Reel Spinner, Upwork Blaster and Phoebe leave
the cutoff off in their settings, so they never run the check. Turning it on is
Dane's decision. Phoebe names no release. The lanes still sign in as
richbenvin; the switch to mentor24 has not happened yet.
