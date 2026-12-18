## 2026-12-17 — Let Dane set how long a working ticket may go quiet before the alarm, on the Settings page (#551)

The quiet-ticket alarm used to speak after a fixed two hours. There is now a
"Quiet Ticket Alarm" group on every project's Settings page with one box,
"Quiet After (Hours)", from 1 to 48, starting at 2 so nothing changes until Dane
moves it. The alarm reads the number each time it runs and prints it on its
first line. If the Settings page cannot be read, the alarm uses 2 hours and says
so on that line, so a passing outage never silences it.
