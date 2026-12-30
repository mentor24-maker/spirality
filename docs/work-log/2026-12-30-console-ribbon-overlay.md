## 2026-12-30 — Console anomaly: Disappearing ribbons

On the Console, the colored ribbon at the bottom of each task used to vanish from every task in a stage once the stage got crowded (five tasks In review, for example). It came back when a task left. The ribbon is how you see how long a task has sat, so losing it hid the thing it is for.

Now the ribbon is an overlay on the bottom of the tile and is never hidden. It has a white backing at 75% with the stage's color on top, and the logo shows through. Full-size tasks read as before. Medium tasks show a one-line ribbon with just the time in the stage. Tiny tasks show a thin colored band with no words. The ticket number sits clear above either one. Live tasks are unchanged: on the map they show no ribbon, and their number stays centered on the full tile. A new test fails if any rule hides the ribbon on a medium or tiny task.
