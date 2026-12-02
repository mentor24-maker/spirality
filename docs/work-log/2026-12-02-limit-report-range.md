## 2026-12-02 — Limit the date range the Reporting page will build (#411)

The Reporting page lets you pick your own start and end dates, and the
tracker then builds one row per day between them. Nothing stopped someone
asking for year 0 to year 9999: that is 3.6 million days, enough to freeze
the tracker for everyone or run it out of memory.

Now the tracker refuses any range longer than two years (731 days) with a
plain message, before it builds anything, and the Reporting page says
"Pick a range of two years or less." on its own, without asking the tracker
at all. A range of two years or less works exactly as before.
