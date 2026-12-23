## 2026-12-22 — Cut the alert phone's 100+ texts a day so one alarm stands out (restart fix)

Review found that every time the tracker restarted (5 to 12 times a day, each time new code is pulled), the hand-over digest forgot what it had already listed and texted every waiting ticket again. Now, after a restart, the digest only picks up tickets that entered "Needs your input" or "Ready to launch" after the previous digest time. Tickets that were already waiting at that digest are not texted twice, and a digest with nothing new sends nothing.
