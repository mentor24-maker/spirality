## 2026-12-01 — Rewrite the opening of LOOP_ENGINEERING.md for the tracker (#396)

The guide every agent session reads second still opened by calling itself a
"seed version" running on a ClickUp list, and listed ClickUp ids that nothing
uses any more. A new session therefore started with a picture of the loop
that had been wrong for weeks.

Its opening now says what is true today: the loop runs against the tracker on
the Mini, set up by each project's `spirality.project.json`, and the relay,
heartbeat and watchdogs are already running. The old ClickUp ids table became
a short table of the settings the ticket door actually reads, and the note
about whose account the token used became the tracker's rule: every loop
signs in as itself, so who wrote a comment is a fact, not a guess. The README
now says "one tracker door", and the old ClickUp setup guide carries a note at
the top saying it is history.
