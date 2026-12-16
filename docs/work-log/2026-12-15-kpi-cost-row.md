## 2026-12-15 — Add two more metris to  Reporting > KPIs pod (#521)

The Key Performance Indicators box on the Reporting page now has a third row of
two figures, each sitting in a gap of the row above. **Monthly Cost** is a fixed
$100 for now (kept in one named constant so a later ticket can make it a
setting). **Cost / Hour** is what the system costs per day divided by the human
hours done per day, shown in dollars to four places (about $0.0167 for 6,000
hours in 30 days). With no estimates in the timeframe it says "no estimates
yet", and with a type picked it says "every type only", the same as the row
above. Clicking either label opens a dialog that explains the figure and shows
the sum with the real numbers. It matters because the cost of running the
system now sits next to the work it bought.
