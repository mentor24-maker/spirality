## 2026-12-29 — Ask Dane each month whether to audit each project

Each project now gets one card a month asking whether to run an audit of it.
The card is a ticket in that project's own queue, filed on the project's own
day of the month (the days are two apart, so the audits and their quota are
spread out). It says when the last audit finished, how many pull requests have
merged since, and which level it recommends, with three choices: a light or
standard audit, a deep one, or skip the month.

Nothing starts until Dane answers. A letter, "go", "light", "standard", "deep"
or "skip" is enough. An audit answer starts the audit and closes the card with
a link to the report; a skip closes the card and says when the next one is due.
If an audit cannot start right now (another one is running, the project is
paused, a usage limit), the card stays open, says why once, and tries again at
the next relay pass. An answer the step cannot read is asked about once more.

Spirality's own audits read only what changed since the last one, and deep is
never recommended for it (engineering rule 9), though Dane can still pick it. A
new `audit.changesOnly` setting in the project's manifest turns that on, and
`npm run audit` gained `--changes-only` to carry it out.

To read the project's day, the tracker now says each project's place in its
list, and `release list --json` prints it.
