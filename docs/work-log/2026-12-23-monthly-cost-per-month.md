## 2026-12-23 — Set the AI's monthly cost for each month

The Reporting page used to treat the AI as costing a flat $100 a month, written into the page's code. Now the tracker keeps one amount per calendar month, starting with September 2026. In the Monthly Cost popup an admin sees a row for every month from September 2026 to next month, types an amount and presses Save; everyone else sees the months and what each one cost for the timeframe picked.

When a new month begins, the tracker saves it at the same amount as the month before, so Dane only edits a month when the cost really changes. Changing an earlier month later does not reach back into months already filled. The Monthly Cost and Cost / Hour tiles are worked out day by day, each day costing its month's amount divided by that month's days, so a timeframe that crosses two months uses each month's own rate. Until an amount is saved, or if the amounts cannot be read, the page still counts $100 a month, exactly as before.

Review fix: months that fall between two saved months are now filled too. Saving December before September used to leave October and November at $0; they now copy the month before them, whatever order the amounts were saved in.
