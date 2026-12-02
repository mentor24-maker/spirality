## 2026-12-01 — Add Progress Reports to Docs section (#399)

The Docs page now has a **Dev Progress Reports** box in its left column,
above Quick Claude Commands. It lists the newest ten weekly reports, and
**View More Reports** opens the rest in the same box. Each report opens on
its own page.

Spirality had no weekly reports before this, so Dane chose to have the
tracker write its own. Every Monday (Mountain time) it writes one report
per project on the week before: what went Live, what is waiting on him,
and how many tasks are in each status. Each report is kept and is never
changed afterwards. The tracker checks every hour, so Monday's report is
written on Monday even if nobody opens the page. Opening the list also
writes it if it is missing.

Why it matters: Dane gets a weekly record of progress without anyone
writing it, and old weeks stay readable instead of being lost. Weeks
before this change have no report: the waiting list and the counts are
only known at the time, so they can't be rebuilt later.
