## 2026-12-24 — List Dane's onboarding steps as links on the setup page

The setup page for a new project now opens with a "Your Steps" list: every
step that needs Dane, in order, each with a link to the exact page (or the
commands to copy), the hand-off it is, and a mark for done, waiting on him now
or not reached yet. The setup wizard writes the list into its state file and
updates it at each stop; the page only reads it and draws it. A project with
no database, Vercel project or domain does not get those rows, and no secret
value is ever in the list.
