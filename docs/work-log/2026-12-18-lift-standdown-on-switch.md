## 2026-12-18 — Switching Claude accounts now lifts the old account's usage-limit pause (#557)

When one Claude account hit its usage limit, every lane paused until that
limit's reset time, even after Dane switched the loops to an account that still
had room. Now the pause remembers which account hit the limit. On each check a
lane reads the account switch; if it names a different account, the pause is
removed, a log line says so, and work starts again within 15 minutes. Pauses
with no recorded account, on the same account, or from a quiet window behave as
before. The switch script now says this, and how to wake a lane at once.
