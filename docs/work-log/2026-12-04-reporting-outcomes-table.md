## 2026-12-04 — On reporting, combine the following into a single table, with each of the following as columns: (#423)

The Reporting page had four separate little tables for how finished work went:
Sent Back, Waiting on You, Closed Without Finishing and Time to Finish. Each
showed one row of totals. They are now one table, Outcomes, with a column for
each: Sent Back (#), Waiting on You (Median), Closed (Not Finished) (#) and
Time to Finish (Median).

The first row is the totals for the timeframe picked at the top. Under it is
one row for every task that finished, or was closed without finishing, in that
timeframe, newest first, each linking to its ticket. A button above the table
folds it down to just the totals row and back. For a very long timeframe the
list shows the newest 200 tasks and says so; the totals always count them all.

Two small changes came with the merge: the old Time to Finish "Longest" and
"Left Out, Never Queued" figures are gone (Dane named only the median), and
Sent Back now counts how many times review sent a task back, rather than how
many tasks were sent back at least once.
