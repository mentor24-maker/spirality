## 2026-12-02 — Update timeframes on Reporting tables (#417)

The Reporting page shows every figure three times, once each for the last
7 days, the last 30 days and all time. Dane asked for one column per figure
instead, with the timeframe picked once at the top. This first half does
the counting behind that: the tracker can now work out every Reporting
figure (how long tasks took, how much programmer time they stood for, where
the time went, the split by type and by who started them, and growth) for
any one date range, or for all time. A picked range is counted in exactly
the same way as the fixed ones, and a test checks that a range of the last
7 days gives the same numbers as the Last 7 Days column. The page still
looks the same until the second half (SP-496) redraws it.

Review sent it back once: in All Time, the tasks-by-day list ran in 24-hour
blocks from the minute the first task was filed, so a task filed late one
evening could land on the next day's date. Now each entry is a real calendar
day in Mountain time, midnight to midnight, including across the November
clock change. All Time's growth figure also showed 0 tasks; it now carries
the real counts.
