## 2026-12-22 — Show waiting production SQL in /my-move for every project

`/my-move` used to find waiting database files by opening StarCaster's own
"SQL waiting for you" ticket by number, so it only ever knew about
StarCaster, and it broke if that ticket changed. It now asks each project's
health report instead, the same one the tracker page's red banner reads.

A new read-only command, `npm run clickup -- health-reports`, prints each
report's project, check, state, note and age, and marks one STALE when its
check has stopped reporting. The `/my-move` instructions say what to show
for an alarm, a warning, a fine report and a stale one, and never say
"Nothing is waiting on you" beside a report it could not trust.
