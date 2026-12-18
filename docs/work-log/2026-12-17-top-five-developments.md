## 2026-12-17 — Add a Top Five Developments section to the weekly report (#546)

Each weekly Dev Progress Report used to list what went Live as a table of
ticket lines. It now opens with a **Top Five Developments** section: up to five
short stories about the week's most significant changes, each saying what
changed and why it matters to the project. Several tickets that together made
one feature are told as one development, with links to those tickets.

Claude writes it, once per report, from the tickets that went Live that week
(it is given only their names, types, and the Brief and Goal of each). The
tracker's hourly check writes it after the report exists, keeps it, and never
rewrites it. If Claude fails or answers badly, nothing is saved, the log says
so, and the next hourly check tries again; the report page says "Being
written; check back within the hour" in the meantime. A week where nothing went
Live gets one plain line and never runs Claude. Each project's newest report
gets one when this ships; older reports are left alone.
