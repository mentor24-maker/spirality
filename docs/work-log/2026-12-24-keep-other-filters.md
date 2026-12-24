## 2026-12-24 — Keep Waiting, Usage, Docs and Reporting filters after a refresh

Four more pages now remember how you left their filters. On Waiting on You, the
Project, Status, Ticket text and the two dates are still set after a refresh,
and Clear Filters clears what is remembered too. On API Usage the Model pick
and the search text stay, and the table is drawn already narrowed. The Docs
page does the same for its Kind pick and search box. Reporting keeps the Type,
the Timeframe and, for a custom range, the Start and End dates; a preset such
as Last 7 Days is counted back from today each time, so it never goes stale.

Why it mattered: every refresh used to throw your filters away, so a filtered
view had to be set up again each visit. This uses the same browser memory the
Tasks views got in the previous change. A remembered choice that is no longer
on offer (a model that has gone, say) shows Any instead of an empty picker, and
if the browser will not keep anything the pages still work and only forget.
Nothing goes to the server.
