## 2026-11-29 — Create project overview page (#363)

Each project now has an Overview page, at `/projects/<slug>/overview`. On the
left are the project's key links: its web address, its GitHub repository, its
Board and List, its Docs and its Details page. On the right are the numbers
that say how it is doing: how many tasks have been finished (all time and in
the last 30 days), how many are open, how many are waiting on Dane, how long a
task usually takes from Queued to Live, how many finished tasks were sent back
for rework, and how many sit in each stage. On a narrow screen the two halves
stack.

None of the numbers are counted afresh: the stage counts are the Details
page's, the rest the Reporting page's, so the three pages always agree. The
Projects table has a new Project Overview icon on each row, and the Details
page a new Overview link, to reach it. This is the first of four slices; the
written overview, the project's task list and the codebase size come next.
