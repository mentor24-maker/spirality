## 2026-12-23 — Standardizing Tasks header

The Tasks views (Board, List, Lanes and Console) now share one header. From the
top: the trail with the green Add Task button at its right; the title, the
Pipeline Stages pod and the view tabs; the Add Task box, shut until you press
the button; the filter bar; then the page. The trails now all start at Tasks
("Tasks > List", "Tasks > Console"), and Tasks is a link everywhere.

Before this, the header was written out twice, once for the Console and once
for the other views, so a change to one could miss the other. It is now one
piece of code, and the look rules state it as the standard. Task Details,
Waiting on You and Search move onto it next (SP-733).
